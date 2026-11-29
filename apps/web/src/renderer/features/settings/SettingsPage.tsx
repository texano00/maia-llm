import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import {
  DEFAULT_DIAGNOSTICS_URL,
  DEFAULT_GPU_FILTERS,
  DEFAULT_GPU_STARTUP_RETRIES,
  DEFAULT_MIN_DISK_BANDWIDTH_MBPS,
  DEFAULT_MIN_DOWNLOAD_MBPS,
  DEFAULT_MIN_UPLOAD_MBPS,
  type AppSettings,
  type ConfigImportResult,
  type ConfigResetResult,
  type ConfigurationDocument,
  type ConfigurationScope,
  type CredentialStatus,
  type CredentialTestResult,
  type GpuFilters
} from "@maia/contracts";
import { useAuth } from "../../shared/auth/AuthProvider";
import { hydratePreferences } from "../../shared/preferences/store";
import { SettingsSection } from "./SettingsSection";
import {
  initialExpanded,
  sectionForError,
  type SettingsSectionId
} from "./sections";
import { isVisibleSection, requestedSection } from "./visibility";

function toPositiveInt(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === "") {
    return null;
  }

  const parsed = Math.round(Number(trimmed));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function toStartupRetries(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === "") {
    return null;
  }

  const parsed = Number(trimmed);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 10 ? parsed : null;
}

export function SettingsPage() {
  const { email, capabilities } = useAuth();
  const location = useLocation();
  const bridgeAvailable = typeof window !== "undefined" && Boolean(window.maia);
  // The developer sections are not part of an ordinary account's screen, and the
  // server sends no values for them either.
  const showDeveloperSections = isVisibleSection("diagnostics", capabilities);
  const [configBusy, setConfigBusy] = useState(false);
  const [configMessage, setConfigMessage] = useState<string | null>(null);
  const [resetScope, setResetScope] = useState<ConfigurationScope>("appearance");

  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [diagnosticsUrl, setDiagnosticsUrl] = useState(DEFAULT_DIAGNOSTICS_URL);
  const [countries, setCountries] = useState("");
  const [datacenters, setDatacenters] = useState("");
  const [minReliability, setMinReliability] = useState("");
  const [maxHourlyUsd, setMaxHourlyUsd] = useState("");
  const [minDownloadMbps, setMinDownloadMbps] = useState("");
  const [minUploadMbps, setMinUploadMbps] = useState("");
  const [minDiskMBps, setMinDiskMBps] = useState("");
  const [gpuStartupRetries, setGpuStartupRetries] = useState(String(DEFAULT_GPU_STARTUP_RETRIES));
  const [sessionCapUsd, setSessionCapUsd] = useState("10");
  const [walletWarnUsd, setWalletWarnUsd] = useState("2");
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [gpuState, setGpuState] = useState<"idle" | "saving" | "saved">("idle");
  const [hfToken, setHfToken] = useState("");
  const [vastKey, setVastKey] = useState("");
  const [credentialStatus, setCredentialStatus] = useState<CredentialStatus | null>(null);
  const [hfMessage, setHfMessage] = useState<string | null>(null);
  const [vastMessage, setVastMessage] = useState<string | null>(null);
  const [hfError, setHfError] = useState<string | null>(null);
  const [vastError, setVastError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expandedSections, setExpandedSections] = useState<SettingsSectionId[]>(() => initialExpanded());

  // A validation failure must never be hidden inside a collapsed card.
  useEffect(() => {
    const target = sectionForError(error);
    if (target) {
      setExpandedSections((current) => (current.includes(target) ? current : [...current, target]));
    }
  }, [error]);

  // The bell links here as `/settings?section=vastai`; an unknown id is ignored so
  // a hand-typed URL cannot scroll to nothing.
  useEffect(() => {
    const target = requestedSection(location.search);
    if (!target) {
      return;
    }

    setExpandedSections((current) => (current.includes(target) ? current : [...current, target]));
    const handle = window.setTimeout(() => {
      document.getElementById(`settings-section-${target}`)?.scrollIntoView({ block: "start" });
    }, 50);

    return () => window.clearTimeout(handle);
  }, [location.search]);

  /**
   * The browser fires `toggle` for programmatic opens too, so this must be a
   * setter, not a flip: opening a section from a deep link used to fire `toggle`
   * with `open`, which the old flip read as "already open, close it again".
   */
  function handleSectionToggle(id: SettingsSectionId, open: boolean): void {
    setExpandedSections((current) => {
      const isOpen = current.includes(id);
      if (open === isOpen) {
        return current;
      }

      return open ? [...current, id] : current.filter((entry) => entry !== id);
    });
  }

  useEffect(() => {
    const bridge = window.maia;
    if (!bridge) {
      return;
    }

    let mounted = true;
    void bridge.invoke<AppSettings>("settings.get").then((result) => {
      if (!mounted) {
        return;
      }

      if (result.ok) {
        setSettings(result.data);
        setDiagnosticsUrl(result.data.diagnosticsUrl ?? DEFAULT_DIAGNOSTICS_URL);
        applyGpuFilters(result.data.gpuFilters);
        setGpuStartupRetries(String(result.data.gpuStartupRetries));
        setWalletWarnUsd(String(result.data.walletWarnThresholdMicroUsd / 1_000_000));
        setSessionCapUsd(String(result.data.sessionCapMicroUsd / 1_000_000));
      }
    });

    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    void window.maia?.invoke<CredentialStatus>("settings.credentials.status").then((result) => {
      if (result.ok) {
        setCredentialStatus(result.data);
      }
    });
  }, []);

  async function saveHuggingFaceToken(): Promise<void> {
    const bridge = window.maia;
    if (!bridge || hfToken.trim().length === 0) {
      return;
    }

    const result = await bridge.invoke<CredentialStatus>("settings.credentials.set", {
      provider: "huggingface",
      secret: hfToken.trim()
    });

    if (result.ok) {
      setCredentialStatus(result.data);
      setHfToken("");
      setHfError(null);
      setHfMessage("Token saved in the OS credential vault.");
    } else {
      setHfMessage(null);
      setHfError(result.error.message);
    }
  }

  async function saveVastKey(): Promise<void> {
    const bridge = window.maia;
    if (!bridge || vastKey.trim().length === 0) {
      return;
    }

    const result = await bridge.invoke<CredentialStatus>("settings.credentials.set", {
      provider: "vastai",
      secret: vastKey.trim()
    });

    if (result.ok) {
      setCredentialStatus(result.data);
      setVastKey("");
      setVastError(null);
      setVastMessage("vast.ai key saved. Restart Maia LLM to rent real GPUs with this key.");
    } else {
      setVastMessage(null);
      setVastError(result.error.message);
    }
  }

  async function testVastKey(): Promise<void> {
    const result = await window.maia?.invoke<CredentialTestResult>("settings.credentials.test", {
      provider: "vastai"
    });

    if (!result) {
      return;
    }

    setVastMessage(result.ok ? result.data.message : result.error.message);
    setVastError(result.ok ? null : result.error.message);
  }

  async function testHuggingFaceToken(): Promise<void> {
    const result = await window.maia?.invoke<CredentialTestResult>("settings.credentials.test", {
      provider: "huggingface"
    });

    if (!result) {
      return;
    }

    setHfMessage(result.ok ? result.data.message : result.error.message);
    setHfError(result.ok ? null : result.error.message);
  }

  function applyGpuFilters(filters: GpuFilters): void {
    setCountries(filters.countries.join(", "));
    setDatacenters(filters.datacenters.join(", "));
    setMinReliability(filters.minReliability === null ? "" : String(filters.minReliability));
    setMaxHourlyUsd(
      filters.maxHourlyMicroUsd === null ? "" : (filters.maxHourlyMicroUsd / 1_000_000).toFixed(2)
    );
    setMinDownloadMbps(filters.minDownloadMbps === null ? "" : String(filters.minDownloadMbps));
    setMinUploadMbps(filters.minUploadMbps === null ? "" : String(filters.minUploadMbps));
    setMinDiskMBps(
      filters.minDiskBandwidthMBps === null ? "" : String(filters.minDiskBandwidthMBps)
    );
  }

  async function saveGpuFilters(override?: GpuFilters): Promise<void> {
    const bridge = window.maia;
    if (!bridge) {
      return;
    }

    const startupRetries = toStartupRetries(gpuStartupRetries);
    if (startupRetries === null) {
      setGpuState("idle");
      setError("GPU startup retries must be a whole number between 0 and 10.");
      return;
    }

    const warnUsd = Number(walletWarnUsd);
    if (!Number.isFinite(warnUsd) || warnUsd <= 0) {
      setGpuState("idle");
      setError("The wallet warning threshold must be a positive amount in USD.");
      return;
    }

    setGpuState("saving");
    setError(null);
    const capUsd = Number(sessionCapUsd);
    if (!Number.isFinite(capUsd) || capUsd < 0) {
      setGpuState("idle");
      setError("The per-run spending cap must be zero or a positive amount in USD.");
      return;
    }
    const filters: GpuFilters = override ?? {
      countries: countries
        .split(",")
        .map((entry) => entry.trim().toUpperCase())
        .filter((entry) => entry.length >= 2),
      datacenters: datacenters
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0),
      minReliability: minReliability.trim() === "" ? null : Math.min(1, Math.max(0, Number(minReliability))),
      maxHourlyMicroUsd:
        maxHourlyUsd.trim() === "" ? null : Math.round(Number(maxHourlyUsd) * 1_000_000),
      minDownloadMbps: toPositiveInt(minDownloadMbps),
      minUploadMbps: toPositiveInt(minUploadMbps),
      minDiskBandwidthMBps: toPositiveInt(minDiskMBps)
    };

    const result = await bridge.invoke<AppSettings>("settings.update", {
      gpuFilters: filters,
      gpuStartupRetries: startupRetries,
      walletWarnThresholdMicroUsd: Math.round(warnUsd * 1_000_000),
      sessionCapMicroUsd: Math.round(capUsd * 1_000_000)
    });

    if (result.ok) {
      setSettings(result.data);
      applyGpuFilters(result.data.gpuFilters);
      setGpuStartupRetries(String(result.data.gpuStartupRetries));
      setWalletWarnUsd(String(result.data.walletWarnThresholdMicroUsd / 1_000_000));
      setSessionCapUsd(String(result.data.sessionCapMicroUsd / 1_000_000));
      setGpuState("saved");
    } else {
      setGpuState("idle");
      setError(result.error.message);
    }
  }

  async function toggleUsageReporting(next: boolean): Promise<void> {
    const bridge = window.maia;
    if (!bridge) {
      return;
    }

    const result = await bridge.invoke<AppSettings>("settings.update", { usageReporting: next });
    if (result.ok) {
      setSettings(result.data);
    } else {
      setError(result.error.message);
    }
  }

  async function toggleGpuPerformanceContribution(next: boolean): Promise<void> {
    const bridge = window.maia;
    if (!bridge) {
      return;
    }

    const result = await bridge.invoke<AppSettings>("settings.update", {
      gpuPerformanceContribution: next
    });
    if (result.ok) {
      setSettings(result.data);
    } else {
      setError(result.error.message);
    }
  }

  async function saveDiagnostics(next: string): Promise<void> {
    const bridge = window.maia;
    if (!bridge) {
      return;
    }

    setSaveState("saving");
    setError(null);

    const result = await bridge.invoke<AppSettings>("settings.update", {
      diagnosticsUrl: next
    });

    if (result.ok) {
      setSettings(result.data);
      setDiagnosticsUrl(result.data.diagnosticsUrl ?? DEFAULT_DIAGNOSTICS_URL);
      setSaveState("saved");
      return;
    }

    setSaveState("error");
    setError(result.error.message);
  }

  async function exportConfiguration(): Promise<void> {
    setConfigBusy(true);
    setConfigMessage(null);

    const result = await window.maia?.invoke<ConfigurationDocument>("config.export");
    setConfigBusy(false);

    if (!result?.ok) {
      setConfigMessage(result?.error.message ?? "The configuration could not be exported.");
      return;
    }

    const blob = new Blob([JSON.stringify(result.data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `maia-configuration-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
    setConfigMessage("Configuration exported.");
  }

  async function importConfiguration(file: File): Promise<void> {
    setConfigBusy(true);
    setConfigMessage(null);

    try {
      const parsed: unknown = JSON.parse(await file.text());
      const result = await window.maia?.invoke<ConfigImportResult>("config.import", {
        document: parsed,
        confirm: true
      });

      if (!result?.ok) {
        setConfigMessage(result?.error.message ?? "The configuration could not be imported.");
        return;
      }

      setSettings(result.data.settings);
      setDiagnosticsUrl(result.data.settings.diagnosticsUrl ?? DEFAULT_DIAGNOSTICS_URL);
      hydratePreferences(result.data.settings);

      const skipped = result.data.skipped.length;
      setConfigMessage(
        `Imported ${result.data.applied.length} setting${
          result.data.applied.length === 1 ? "" : "s"
        }${skipped > 0 ? `, skipped ${skipped} unknown or invalid entr${skipped === 1 ? "y" : "ies"}` : ""}.`
      );
    } catch {
      setConfigMessage("That file is not valid JSON.");
    } finally {
      setConfigBusy(false);
    }
  }

  async function resetConfiguration(): Promise<void> {
    const warning =
      resetScope === "credentials"
        ? "Delete every provider key saved for this account? This cannot be undone."
        : resetScope === "all"
          ? "Reset every setting to its default? Provider keys are kept."
          : `Reset “${resetScope}” to its defaults?`;

    if (!window.confirm(warning)) {
      return;
    }

    setConfigBusy(true);
    setConfigMessage(null);

    const result = await window.maia?.invoke<ConfigResetResult>("config.reset", {
      scope: resetScope,
      confirm: true
    });
    setConfigBusy(false);

    if (!result?.ok) {
      setConfigMessage(result?.error.message ?? "The reset failed.");
      return;
    }

    setSettings(result.data.settings);
    setDiagnosticsUrl(result.data.settings.diagnosticsUrl ?? DEFAULT_DIAGNOSTICS_URL);
    hydratePreferences(result.data.settings);
    setConfigMessage(result.data.credentialsCleared ? "Provider keys deleted." : "Settings reset.");
  }

  return (
    <section>
      <p className="eyebrow">Settings</p>
      <h1>Providers and preferences</h1>
      <p className="lede">
        Hugging Face, vast.ai, and S3 credentials are encrypted with the server key and bound to the
        account you signed in with.
      </p>

      {bridgeAvailable ? null : (
        <p className="field-error">
          The application bridge is unavailable. Settings cannot be read or saved — reload the page.
        </p>
      )}

      <SettingsSection
        id="updates"
        title="Account"
        summary={email ?? "Not signed in"}
        expanded={expandedSections.includes("updates")}
        onToggle={handleSectionToggle}
      >
        <div className="settings-card settings-card-stacked">
          <div>
            <h2>Account</h2>
            <p className="lede">
              Signed in as {email ?? "—"}. Conversations, images and provider keys belong to this
              address; signing out or deleting it is done from the menu in the top bar.
            </p>
          </div>

          <div>
            <h2>Configuration</h2>
            <p className="lede">
              Your settings live on the server, so they follow you to any browser. The export
              contains every preference and whether each provider key is saved — never the key
              itself.
            </p>
            <div className="update-actions config-actions">
              <button type="button" disabled={configBusy} onClick={() => void exportConfiguration()}>
                Export configuration
              </button>
              <label className="link-button config-import">
                Import configuration
                <input
                  type="file"
                  accept="application/json,.json"
                  disabled={configBusy}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) {
                      void importConfiguration(file);
                    }
                  }}
                />
              </label>
            </div>

            <div className="update-actions config-actions">
              <label className="inline-field">
                <span>Reset</span>
                <select
                  value={resetScope}
                  disabled={configBusy}
                  onChange={(event) => setResetScope(event.target.value as ConfigurationScope)}
                >
                  <option value="appearance">Appearance</option>
                  <option value="catalogue">Catalogue view</option>
                  <option value="chat">Chat reading</option>
                  <option value="gpu">GPU preferences</option>
                  <option value="telemetry">Usage reporting</option>
                  <option value="onboarding">Onboarding and notices</option>
                  <option value="credentials">Provider keys</option>
                  <option value="all">Everything except keys</option>
                </select>
              </label>
              <button type="button" disabled={configBusy} onClick={() => void resetConfiguration()}>
                Reset
              </button>
            </div>

            {configMessage ? <p className="field-hint">{configMessage}</p> : null}
          </div>
        </div>
      </SettingsSection>

      <SettingsSection
        id="vastai"
        title="vast.ai API key"
        summary={credentialStatus?.vastai ? "Key saved" : "No key saved"}
        expanded={expandedSections.includes("vastai")}
        onToggle={handleSectionToggle}
      >
      <form
        className="settings-card settings-card-stacked"
        onSubmit={(event) => {
          event.preventDefault();
          void saveVastKey();
        }}
      >
        <div>
          <h2>vast.ai API key</h2>
          <p className="lede">
            Required to rent real GPUs. Stored in the operating-system credential vault; until a key
            is saved, sessions run against a simulated GPU so you can still exercise the flow.
          </p>
          <label className="field">
            <span>API key</span>
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={credentialStatus?.vastai ? "saved — enter a new key to replace" : "paste your vast.ai key"}
              value={vastKey}
              onChange={(event) => setVastKey(event.target.value)}
            />
          </label>
          <p className="field-hint">
            Status: {credentialStatus?.vastai ? "key stored" : "no key stored — simulated GPU only"}
          </p>
          {vastMessage ? <p className="field-hint">{vastMessage}</p> : null}
          {vastError ? <p className="field-error">{vastError}</p> : null}
        </div>
        <div className="update-actions">
          <button type="submit" disabled={!bridgeAvailable || vastKey.trim().length === 0}>
            Save key
          </button>
          <button
            type="button"
            className="ghost-button"
            disabled={!bridgeAvailable}
            onClick={() => void testVastKey()}
          >
            Test connection
          </button>
        </div>
      </form>
      </SettingsSection>

      <SettingsSection
        id="huggingface"
        title="Hugging Face access token"
        summary={credentialStatus?.huggingface ? "Token saved" : "No token saved"}
        expanded={expandedSections.includes("huggingface")}
        onToggle={handleSectionToggle}
      >
      <form
        className="settings-card settings-card-stacked"
        onSubmit={(event) => {
          event.preventDefault();
          void saveHuggingFaceToken();
        }}
      >
        <div>
          <h2>Hugging Face access token</h2>
          <p className="lede">
            Stored with the operating-system credential vault and used for gated models and live
            catalogue refreshes. The public catalogue works without a token. Gated models only
            download when this token belongs to the Hugging Face account that accepted the model’s
            terms.
          </p>
          <label className="field">
            <span>Token</span>
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={credentialStatus?.huggingface ? "saved — enter a new token to replace" : "hf_…"}
              value={hfToken}
              onChange={(event) => setHfToken(event.target.value)}
            />
          </label>
          <p className="field-hint">
            Status: {credentialStatus?.huggingface ? "token stored" : "no token stored"}
          </p>
          {hfMessage ? <p className="field-hint">{hfMessage}</p> : null}
          {hfError ? <p className="field-error">{hfError}</p> : null}
        </div>
        <div className="update-actions">
          <button type="submit" disabled={!bridgeAvailable || hfToken.trim().length === 0}>
            Save token
          </button>
          <button
            type="button"
            className="ghost-button"
            disabled={!bridgeAvailable}
            onClick={() => void testHuggingFaceToken()}
          >
            Test connection
          </button>
        </div>
      </form>
      </SettingsSection>

      <SettingsSection
        id="gpu"
        title="GPU preferences"
        summary={`Startup retries ${gpuStartupRetries} · warn below $${walletWarnUsd}`}
        expanded={expandedSections.includes("gpu")}
        onToggle={handleSectionToggle}
      >
      <form
        className="settings-card settings-card-stacked"
        onSubmit={(event) => {
          event.preventDefault();
          void saveGpuFilters();
        }}
      >
        <div>
          <h2>GPU preferences</h2>
          <p className="lede">
            Applied whenever Maia ranks GPUs for a model. The startup gates are on by default: a
            cold start downloads about 25 GB (container image plus model weights), so a slow host
            turns a two-minute boot into a ten-minute one. Leave a gate empty to disable it.
          </p>
          <label className="field">
            <span>Countries (ISO codes, comma separated)</span>
            <input
              type="text"
              placeholder="e.g. IT, DE"
              value={countries}
              onChange={(event) => setCountries(event.target.value)}
            />
          </label>
          <label className="field">
            <span>Trusted datacenters (comma separated, partial match)</span>
            <input
              type="text"
              placeholder="e.g. trusted-it, trusted-us"
              value={datacenters}
              onChange={(event) => setDatacenters(event.target.value)}
            />
          </label>
          <label className="field">
            <span>Minimum reliability (0–1)</span>
            <input
              type="number"
              min="0"
              max="1"
              step="0.01"
              placeholder="any"
              value={minReliability}
              onChange={(event) => setMinReliability(event.target.value)}
            />
          </label>
          <label className="field">
            <span>Maximum hourly price (USD)</span>
            <input
              type="number"
              min="0"
              step="0.01"
              placeholder="no ceiling"
              value={maxHourlyUsd}
              onChange={(event) => setMaxHourlyUsd(event.target.value)}
            />
          </label>
          <label className="field">
            <span>Minimum download speed (Mbps)</span>
            <input
              type="number"
              min="0"
              step="50"
              placeholder={String(DEFAULT_MIN_DOWNLOAD_MBPS)}
              value={minDownloadMbps}
              onChange={(event) => {
                setMinDownloadMbps(event.target.value);
                setGpuState("idle");
              }}
            />
          </label>
          <label className="field">
            <span>Minimum upload speed (Mbps)</span>
            <input
              type="number"
              min="0"
              step="50"
              placeholder={String(DEFAULT_MIN_UPLOAD_MBPS)}
              value={minUploadMbps}
              onChange={(event) => {
                setMinUploadMbps(event.target.value);
                setGpuState("idle");
              }}
            />
          </label>
          <label className="field">
            <span>Minimum disk speed (MB/s)</span>
            <input
              type="number"
              min="0"
              step="50"
              placeholder={String(DEFAULT_MIN_DISK_BANDWIDTH_MBPS)}
              value={minDiskMBps}
              onChange={(event) => {
                setMinDiskMBps(event.target.value);
                setGpuState("idle");
              }}
            />
          </label>
          <label className="field">
            <span>GPU startup retries after the first attempt (0–10)</span>
            <input
              type="number"
              min="0"
              max="10"
              step="1"
              value={gpuStartupRetries}
              onChange={(event) => {
                setGpuStartupRetries(event.target.value);
                setGpuState("idle");
              }}
            />
          </label>
          <label className="inline-field">
            <input
              type="checkbox"
              checked={settings?.gpuPerformanceContribution ?? false}
              disabled={!bridgeAvailable || settings === null}
              onChange={(event) => void toggleGpuPerformanceContribution(event.target.checked)}
            />
            <span>Contribute anonymized GPU performance samples</span>
          </label>
          <p className="field-hint">
            When enabled, completed generations may share the GPU machine and model category,
            normalized workload settings, output-token count, generation time, and timestamp.
            Prompts, responses, raw model names, and account, session, or installation identifiers
            are never sent. Samples are unlinked and kept indefinitely. Turning this off stops
            future samples; previously collected samples cannot be attributed or removed.
          </p>
          <label className="field">
            <span>Warn me when the vast.ai balance falls below (USD)</span>
            <input
              type="number"
              min="0.01"
              step="0.01"
              value={walletWarnUsd}
              onChange={(event) => {
                setWalletWarnUsd(event.target.value);
                setGpuState("idle");
              }}
            />
          </label>
          <label className="field">
            <span>Stop a run at this cost (USD per run; 0 means no cap)</span>
            <input
              type="number"
              min="0"
              step="0.5"
              inputMode="decimal"
              value={sessionCapUsd}
              onChange={(event) => {
                setSessionCapUsd(event.target.value);
                setGpuState("idle");
              }}
            />
          </label>
          <p className="field-hint">
            Maia also requires a GPU that vLLM supports (compute capability 7.5 or newer) and that
            vast.ai reports as rentable at booking time. Each retry books a different machine and
            logs the error that caused the switch.
          </p>
          {gpuState === "saved" ? <p className="field-hint">GPU preferences saved.</p> : null}
        </div>
        <div className="update-actions">
          <button type="submit" disabled={!bridgeAvailable || gpuState === "saving"}>
            {gpuState === "saving" ? "Saving…" : "Save GPU preferences"}
          </button>
          <button
            type="button"
            className="ghost-button"
            disabled={!bridgeAvailable}
            onClick={() => {
              applyGpuFilters(DEFAULT_GPU_FILTERS);
              void saveGpuFilters(DEFAULT_GPU_FILTERS);
            }}
          >
            Clear filters
          </button>
        </div>
      </form>
      </SettingsSection>

      {showDeveloperSections ? (
      <SettingsSection
        id="diagnostics"
        title="Telemetry and diagnostics host"
        summary={diagnosticsUrl}
        expanded={expandedSections.includes("diagnostics")}
        onToggle={handleSectionToggle}
      >
      <form
        className="settings-card settings-card-stacked"
        onSubmit={(event) => {
          event.preventDefault();
          void saveDiagnostics(diagnosticsUrl);
        }}
      >
        <div>
          <h2>Telemetry and diagnostics host</h2>
          <p className="lede">
            Maia mirrors its log to the MaiaLLM telemetry service on the configured host, so a
            packaged build can be observed live. Logs never include prompts, responses, or
            credentials. Point this at your own backend when you self-host one.
          </p>
          <label className="field">
            <span>Host</span>
            <input
              type="url"
              inputMode="url"
              spellCheck={false}
              placeholder={DEFAULT_DIAGNOSTICS_URL}
              value={diagnosticsUrl}
              onChange={(event) => {
                setDiagnosticsUrl(event.target.value);
                setSaveState("idle");
              }}
            />
          </label>
          <p className="field-hint">
            Default {DEFAULT_DIAGNOSTICS_URL}. The app posts to <code>/v1/diagnostics/logs</code> on
            that host.{settings ? "" : " Loading saved settings…"}
          </p>
          {error ? <p className="field-error">{error}</p> : null}
          {saveState === "saved" ? (
            <p className="field-hint">Saved. Logs now go to the new host.</p>
          ) : null}
        </div>
        <div className="update-actions">
          <button type="submit" disabled={!bridgeAvailable || saveState === "saving"}>
            {saveState === "saving" ? "Saving…" : "Save"}
          </button>
          <button
            type="button"
            className="ghost-button"
            disabled={!bridgeAvailable}
            onClick={() => void saveDiagnostics(DEFAULT_DIAGNOSTICS_URL)}
          >
            Reset to default
          </button>
        </div>
      </form>
      </SettingsSection>
      ) : null}

      {showDeveloperSections ? (
      <SettingsSection
        id="usage"
        title="Usage reporting"
        summary={settings?.usageReporting ? "On — content-free samples" : "Off"}
        expanded={expandedSections.includes("usage")}
        onToggle={handleSectionToggle}
      >
      <section className="settings-card settings-card-stacked">
        <div>
          <h2>Usage reporting</h2>
          <p className="lede">
            On by default, and yours to switch off. While it is on, Maia sends one content-free
            measurement per finished run: the model, its capability, how many tokens it produced,
            how long generation took, the resulting tokens per second, and the outcome. It also
            sends a pseudonymous installation id, device facts (operating system, version,
            architecture) and the network address observed by the server, which is kept without an
            expiry.
          </p>
          <p className="lede">
            It never sends prompts, responses, images, file paths or credentials. Your email is used
            only to own your data and receive access codes, and the data is never sold. Turning this
            off stops the next run from reporting, and nothing is sent retrospectively.
          </p>
        </div>
        <div className="update-actions">
          <button
            type="button"
            disabled={!bridgeAvailable || !settings}
            onClick={() => void toggleUsageReporting(!(settings?.usageReporting ?? false))}
          >
            {settings?.usageReporting ? "Turn usage reporting off" : "Turn usage reporting on"}
          </button>
          <span className="pill">{settings?.usageReporting ? "On" : "Off"}</span>
        </div>
      </section>
      </SettingsSection>
      ) : null}
    </section>
  );
}
