# Data Model: GPU Reliability Insights

## Existing GPU machine profile

Persisted in the portal's `gpu_machines` table; one record per provider machine.

| Field | Type | Rules |
|---|---|---|
| `machine_id` | integer | Stable provider machine identifier; primary key |
| `gpu_name` | bounded string | Provider GPU characteristic, not an offer title |
| `status` | enum | `good`, `unstable`, or `unknown` |
| `successes`, `failures` | nonnegative integers | Outcome counters |
| `last_success_at`, `last_failure_at` | nullable timestamp | Most recent outcome times |
| `updated_at` | timestamp | Last profile update |
| effective quarantine | derived | `unstable` verdict expires according to the existing six-hour default/configuration |

The legacy free-form `last_error` value is cleared by migration and is never
populated. For compatibility with older GPU clients, serializers may retain a
`lastError: null` field, but never return free-form error content. The existing
verdict and override behavior remain in the reputation service.

## Provisioning outcome

Append-only record in `gpu_reports`, extended with normalized failure metadata.

| Field | Type | Rules |
|---|---|---|
| `id` | database identifier | Primary key |
| `machine_id` | integer | References the machine profile |
| `outcome` | enum | `success` or `failure` |
| `gpu_name` | bounded string | GPU characteristic observed for the attempt |
| `offer_id` | nullable integer | Ephemeral marketplace offer reference, if present |
| `failure_reason` | nullable enum | Required for a failure; absent on success |
| `elapsed_ms` | nullable nonnegative integer | Failed-start elapsed time; null on success |
| `reported_at` | timestamp | Server-recorded time |

Failure reasons are stable categories such as `not_running_timeout`,
`instance_terminal`, `container_start`, `no_progress`, and
`other_startup_failure`. Do not persist exception messages, logs, provider
messages, credentials, or model identifiers. Migration clears legacy
`gpu_reports.error` and `gpu_machines.last_error` values.

## Performance contribution preference

An account-level setting managed by the existing settings service.

| Field | Type | Rules |
|---|---|---|
| `gpuPerformanceContribution` | boolean | Defaults to `false`; only an explicit account-owner action enables it |

Disabling this setting stops future cross-run performance submissions without
changing provisioning or local per-run metrics. Previously submitted records
are de-identified and retained indefinitely; they cannot be located by account
for individual deletion.

## GPU performance sample

Stored in a new portal `gpu_performance_samples` table. Samples are retained
indefinitely and have no foreign key to an account, installation, session, or
conversation. Ingestion requires the existing server-to-server
`MAIA_INTERNAL_TOKEN`; the secret is used only to authorize the request and is
not included in the sample or stored record.

| Field | Type | Rules |
|---|---|---|
| `id` | database identifier | Primary key |
| `machine_id` | integer | Provider machine identifier; never an offer identifier |
| `gpu_name` | bounded normalized string | GPU model characteristic |
| `model_type` | enum | `text`, `text-to-image`, `image-to-text`, or `image-to-image`; never a raw repository ID |
| `parameter_band` | enum | `unknown`, `0-7B`, `8-14B`, `15-30B`, `31-70B`, or `>70B` |
| `runtime` | enum | `vllm` or `llamacpp`, matching `inferenceRuntimeSchema` |
| `quantization_band` | enum | `unknown`, `q2`, `q3`, `q4`, `q5`, `q6`, `q8`, `f16`, or `other` |
| `context_band` | enum | `unknown`, `<=8k`, `8-32k`, `32-128k`, or `>128k` |
| `output_tokens` | positive integer | Reliable generated output-token count |
| `generation_ms` | positive integer | Generation duration; excludes model load and prompt processing |
| `tokens_per_minute` | positive finite number | Derived as `output_tokens * 60000 / generation_ms` |
| `occurred_at` | timestamp | Time of the completed generation |
| `received_at` | timestamp | Portal receipt time |

Strict validation rejects additional keys and malformed or non-finite numeric
values. `gpu_name` is limited to 120 characters. No free-form
model/configuration strings, account/session/install identifiers,
prompt/response data, API keys, or network addresses are stored.
Add indexes for `(machine_id, occurred_at)` and workload-dimension/time queries.

## Performance summary

Computed from valid samples for one machine and one normalized workload group.

| Field | Type | Meaning |
|---|---|---|
| `machine_id`, `gpu_name` | identifier and string | Machine and GPU characteristics |
| normalized workload dimensions | bounded enums | Model/runtime/configuration comparison key |
| `median_tokens_per_minute` | nullable number | Median of valid sample rates |
| `sample_count` | integer | Number of samples represented |
| `last_observed_at` | nullable timestamp | Newest observation in the selected window |
| `ranking_eligible` | boolean | At least five valid samples in the previous 30 days |

Stale, sparse, and missing summaries remain distinguishable in the admin view.
Only `ranking_eligible` groups may affect offer preference.

## Operator insight

An admin-only projection combining machine profiles, recent normalized
provisioning outcomes, effective quarantine, and workload performance summaries.
It excludes legacy error text and all account, installation, session,
conversation, prompt/response, credential, and network-address fields.
