# Data Model: Vast.ai Port Discovery

## Scope

This feature changes how an existing model run discovers and verifies its serving endpoint. It does not add a persistence entity or database migration.

## Entities

### Provider Port Mapping

A transient fact read from the Vast.ai instance response.

| Field | Meaning | Validation |
|---|---|---|
| Internal port | Port requested by the model-serving container | Positive integer; identifies the configured serving port |
| Protocol | Transport protocol for the mapping | Must be TCP for the HTTP inference endpoint |
| Public host port | Provider-assigned external port on the public host | Positive integer; may differ from the internal port |
| Public host | Public address reported for this instance | Non-empty before forming an endpoint |

Mappings are provider-owned observations. They are not persisted independently or copied into operational logs.

### Verified Serving Endpoint

The public address and port for the selected model, after a valid inference request succeeds.

| Field | Meaning | Validation |
|---|---|---|
| Host | Public host of the rented instance | Taken from the provider instance record |
| Port | Provider-assigned public port | Taken from the valid mapping for the serving port |
| Model | Selected model identifier | Must match the run's model |
| Serving verdict | Whether a valid inference response was received | True only after the inference probe succeeds |

The existing provider endpoint resolver and session endpoint fields carry this endpoint. No new fields are required.

### Model Run

The existing run lifecycle remains unchanged: a run stays `provisioning` until the model answers inference, becomes ready/active only after verification, and ends only through an existing confirmed terminal condition or user-directed stop. Its existing endpoint host and port are associated with that run.

## Validation and State Rules

1. The public port is an externally assigned mapping value; it is never assumed to equal the container's internal port.
2. A mapping is eligible only when its internal port corresponds to the configured model-serving port and its protocol is TCP.
3. A public endpoint is serving only after `probeInference` succeeds for the run's selected model.
4. Missing, delayed, or malformed mapping metadata is an unresolved observation. It is not, on its own, a `port_not_published` verdict or release event.
5. Existing confirmed fatal errors, instance disappearance, no-progress policy, spending cap, and user stop continue to govern terminal transitions.
6. Only the verified host and public port are returned as the run's serving endpoint. Existing logging restrictions on host addresses and credentials remain in force.

## Relationships

- One model run may observe zero or more provider mapping facts while it starts.
- At most one verified serving endpoint is exposed for a run at a time.
- The verified endpoint belongs to exactly one model run and is withdrawn when that run stops serving.
