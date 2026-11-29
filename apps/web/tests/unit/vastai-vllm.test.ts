import { describe, expect, it, vi } from "vitest";
import {
  buildSearchQuery,
  classifyOffer,
  estimateDiskGb,
  estimateGpuRamGb,
  isBookableOffer,
  isOfferUnavailableError,
  isRentableOffer,
  readCountry,
  readMappedPort,
  readPublicHost,
  toComputeOffer,
} from "../../src/main/services/providers/vastai/client";
import { createVastComputeProvider } from "../../src/main/services/providers/vastai/compute-provider";
import type { VastAiClient } from "../../src/main/services/providers/vastai/client";
import { VastAiClient as VastAiClientImpl } from "../../src/main/services/providers/vastai/client";
import { ProviderHttpError } from "../../src/main/services/providers/http";
import { modelPath } from "../../src/main/services/catalogue/huggingface-source";
import {
  createVllmRuntime,
  parseChunk,
  parseSseStream,
} from "../../src/main/services/inference/vllm";

const filters = {
  countries: ["IT", "DE"],
  datacenters: ["trusted-it"],
  minReliability: 0.95,
  maxHourlyMicroUsd: 2_000_000,
};

describe("vast.ai offer search", () => {
  it("translates user filters into an API query", () => {
    const query = buildSearchQuery({ gpu_ram_gb: 24, maxHourlyMicroUsd: 1_500_000, filters });

    expect(query).toMatchObject({
      num_gpus: { eq: 1 },
      gpu_ram: { gte: 24 * 1024 },
      dph_total: { lte: 1.5 },
      reliability2: { gte: 0.95 },
      geolocation: { in: ["IT", "DE"] },
    });
    // Non-numeric trusted "datacenter" entries cannot be matched to a machine id
    // and an empty `in` list would match nothing, so the filter is omitted.
    expect(query.machine_id).toBeUndefined();
  });

  it("asks for enough container disk for the model, and never for an empty list", () => {
    const query = buildSearchQuery({
      gpu_ram_gb: 24,
      maxHourlyMicroUsd: null,
      minDiskGb: 80,
      filters: {
        countries: [],
        datacenters: ["12", "not-a-number"],
        minReliability: null,
        maxHourlyMicroUsd: null,
      },
    });

    expect(query.disk_space).toEqual({ gte: 80 });
    expect(query.geolocation).toBeUndefined();
    expect(query.machine_id).toEqual({ in: [12] });
  });

  it("asks for GPUs vLLM can actually run on", () => {
    const query = buildSearchQuery({ gpu_ram_gb: 24, maxHourlyMicroUsd: null, filters: undefined });

    expect(query.compute_cap).toEqual({ gte: 7.5 });
  });

  it("skips offers whose machine cannot be booked", () => {
    // vast.ai keeps listing asks that are no longer available; booking one
    // answers `400 no_such_ask`, which is the error this filter prevents.
    expect(isRentableOffer({ rentable: false })).toBe(false);
    expect(isRentableOffer({ rentable: true })).toBe(true);
    expect(isRentableOffer({})).toBe(true);

    expect(isBookableOffer({ id: 1, rentable: false, compute_cap: 860 })).toBe(false);
    expect(isBookableOffer({ id: 2, rentable: true, compute_cap: 700 })).toBe(false);
    expect(isBookableOffer({ id: 3, rentable: true, compute_cap: 860 })).toBe(true);
    expect(isBookableOffer({ id: 4, rentable: true })).toBe(true);
  });

  it("enforces the startup speed gates and says which one failed", () => {
    const gates = { minDownloadMbps: 1000, minUploadMbps: 200, minDiskBandwidthMBps: 500 };

    expect(classifyOffer({ id: 1, rentable: false }, gates)).toBe("not-rentable");
    expect(classifyOffer({ id: 2, rentable: true, compute_cap: 700 }, gates)).toBe(
      "unsupported-capability",
    );
    expect(classifyOffer({ id: 3, rentable: true, compute_cap: 860, inet_down: 300 }, gates)).toBe(
      "too-slow",
    );
    expect(
      classifyOffer(
        { id: 4, rentable: true, compute_cap: 860, inet_down: 2000, inet_up: 50 },
        gates,
      ),
    ).toBe("too-slow");
    expect(
      classifyOffer(
        { id: 5, rentable: true, compute_cap: 860, inet_down: 2000, inet_up: 500, disk_bw: 120 },
        gates,
      ),
    ).toBe("too-slow");
    expect(
      classifyOffer(
        { id: 6, rentable: true, compute_cap: 860, inet_down: 2000, inet_up: 500, disk_bw: 1200 },
        gates,
      ),
    ).toBe("bookable");
    // Empty gates must not reject anything.
    expect(classifyOffer({ id: 7, rentable: true, compute_cap: 860, inet_down: 10 })).toBe(
      "bookable",
    );
  });

  it("sends the startup gates to vast.ai", () => {
    const query = buildSearchQuery({
      gpu_ram_gb: 24,
      maxHourlyMicroUsd: null,
      filters: {
        countries: [],
        datacenters: [],
        minReliability: null,
        maxHourlyMicroUsd: null,
        minDownloadMbps: 1000,
        minUploadMbps: 200,
        minDiskBandwidthMBps: 500,
      },
    });

    expect(query.inet_down).toEqual({ gte: 1000 });
    expect(query.inet_up).toEqual({ gte: 200 });
    expect(query.disk_bw).toEqual({ gte: 500 });
  });

  it("sizes the disk after the checkpoint instead of a fixed 64 GB", () => {
    expect(estimateDiskGb(null)).toBe(64);
    expect(estimateDiskGb(7.6e9)).toBe(64);
    expect(estimateDiskGb(70e9)).toBeGreaterThan(150);
  });

  it("recognises an offer that vanished between search and booking", () => {
    const gone = new ProviderHttpError(
      "INVALID_REQUEST",
      "PUT /api/v0/asks/999999999/ failed with status 400: invalid_args — error 404/3603: no_such_ask  Instance type by id 999999999 is not available.",
      false,
      400,
    );

    expect(isOfferUnavailableError(gone)).toBe(true);
    expect(
      isOfferUnavailableError(
        new Error("vast.ai did not return an instance id; the offer may no longer be available."),
      ),
    ).toBe(true);
    expect(
      isOfferUnavailableError(
        new ProviderHttpError("NOT_AUTHENTICATED", "Provider rejected the credentials", false, 401),
      ),
    ).toBe(false);
    expect(isOfferUnavailableError(new Error("disk too small"))).toBe(false);
  });

  it("sends no constraints when the user has no filters", () => {
    const query = buildSearchQuery({ gpu_ram_gb: 16, maxHourlyMicroUsd: null, filters: undefined });

    expect(query.dph_total).toBeUndefined();
    expect(query.reliability2).toBeUndefined();
    expect(query.geolocation).toBeUndefined();
    expect(query.machine_id).toBeUndefined();
  });

  it("maps an offer payload and ignores incomplete ones", () => {
    expect(
      toComputeOffer({ id: 42, gpu_name: "RTX 4090", gpu_ram: 24_576, dph_total: 0.44 }),
    ).toMatchObject({
      offerId: 42,
      gpuName: "RTX 4090",
      gpuRamGb: 24,
      hourlyRateMicroUsd: 440_000,
      simulated: false,
    });

    expect(toComputeOffer({ id: 1 })).toBeNull();
  });

  it("reads the country out of the geolocation label", () => {
    expect(readCountry("Italy, IT")).toBe("IT");
    expect(readCountry(", CN")).toBe("CN");
    expect(readCountry("")).toBeNull();
    expect(readCountry(undefined)).toBeNull();
  });

  it("keeps the Hugging Face namespace slash literal", () => {
    expect(modelPath("Qwen/Qwen2.5-7B-Instruct")).toBe("Qwen/Qwen2.5-7B-Instruct");
    expect(modelPath("a b/c d")).toBe("a%20b/c%20d");
  });

  it("sizes VRAM from the parameter count", () => {
    expect(estimateGpuRamGb(7_000_000_000)).toBe(24);
    expect(estimateGpuRamGb(70_000_000_000)).toBe(160);
    expect(estimateGpuRamGb(null)).toBe(24);
  });

  it("reads the mapped host and port defensively", () => {
    expect(
      readMappedPort({ ports: { "8000/tcp": [{ HostIp: "203.0.113.5", HostPort: "32100" }] } }),
    ).toBe(32_100);
    expect(readMappedPort({})).toBeNull();
    expect(readPublicHost({ public_ipaddr: "203.0.113.5:22" })).toBe("203.0.113.5");
    expect(readPublicHost({})).toBeNull();
  });
});

describe("vast.ai offer picking", () => {
  it("only returns offers that are rentable, vLLM-capable and fast enough", async () => {
    const offers = [
      // cheapest, but the machine is not rentable: booking it answers no_such_ask
      {
        id: 1,
        gpu_name: "RTX 4090",
        gpu_ram: 24_576,
        dph_total: 0.1,
        rentable: false,
        compute_cap: 890,
        inet_down: 5000,
        inet_up: 1000,
        disk_bw: 2000,
      },
      // cheapest rentable, but Volta: vLLM cannot run on it
      {
        id: 2,
        gpu_name: "Tesla V100",
        gpu_ram: 32_768,
        dph_total: 0.07,
        rentable: true,
        compute_cap: 700,
        inet_down: 5000,
        inet_up: 1000,
        disk_bw: 2000,
      },
      // rentable and supported, but a 300 Mbps downlink
      {
        id: 3,
        gpu_name: "RTX 3090",
        gpu_ram: 24_576,
        dph_total: 0.12,
        rentable: true,
        compute_cap: 860,
        inet_down: 300,
        inet_up: 900,
        disk_bw: 2000,
      },
      // the one that should win
      {
        id: 4,
        gpu_name: "RTX 3090",
        gpu_ram: 24_576,
        dph_total: 0.14,
        rentable: true,
        compute_cap: 860,
        inet_down: 2000,
        inet_up: 900,
        disk_bw: 1200,
      },
    ];

    const fake = { searchOffers: async () => offers } as unknown as VastAiClient;
    const provider = createVastComputeProvider({
      getApiKey: async () => "key",
      getParameterCount: async () => 7.6e9,
      clientFactory: () => fake,
      getFilters: () => ({
        countries: [],
        datacenters: [],
        minReliability: null,
        maxHourlyMicroUsd: null,
        minDownloadMbps: 1000,
        minUploadMbps: 200,
        minDiskBandwidthMBps: 500,
      }),
    });

    const offer = await provider.findOffer({ modelId: "Qwen/Qwen2.5-7B-Instruct" });

    expect(offer?.offerId).toBe(4);
    expect(offer?.hourlyRateMicroUsd).toBe(140_000);
  });

  it("honours the exclusion list so a retry moves to a different machine", async () => {
    const offers = [
      {
        id: 10,
        gpu_name: "RTX 3090",
        gpu_ram: 24_576,
        dph_total: 0.12,
        rentable: true,
        compute_cap: 860,
        inet_down: 2000,
        inet_up: 900,
        disk_bw: 1200,
      },
      {
        id: 11,
        gpu_name: "L40S",
        gpu_ram: 48_000,
        dph_total: 0.34,
        rentable: true,
        compute_cap: 890,
        inet_down: 3000,
        inet_up: 900,
        disk_bw: 1500,
      },
    ];

    const fake = { searchOffers: async () => offers } as unknown as VastAiClient;
    const provider = createVastComputeProvider({
      getApiKey: async () => "key",
      getParameterCount: async () => 7.6e9,
      clientFactory: () => fake,
    });

    const first = await provider.findOffer({ modelId: "Qwen/Qwen2.5-7B-Instruct" });
    const second = await provider.findOffer({
      modelId: "Qwen/Qwen2.5-7B-Instruct",
      excludeOfferIds: [10],
    });

    expect(first?.offerId).toBe(10);
    expect(second?.offerId).toBe(11);
  });

  it("starts vLLM with the flags that cut boot time, and publishes the port", async () => {
    let captured: { args: string[]; env: Record<string, string>; port?: number } | null = null;
    const fake = {
      async createInstance(input: { args: string[]; env: Record<string, string>; port?: number }) {
        captured = input;
        return 9001;
      },
    } as unknown as VastAiClient;

    const provider = createVastComputeProvider({
      getApiKey: async () => "key",
      getParameterCount: async () => 7.6e9,
      clientFactory: () => fake,
    });

    await provider.createInstance(
      {
        offerId: 1,
        gpuName: "RTX 3090",
        gpuRamGb: 24,
        hourlyRateMicroUsd: 120_000,
        expectedWaitMinutes: 3,
        simulated: false,
      },
      { label: "maia:test", modelId: "Qwen/Qwen2.5-7B-Instruct" },
    );

    const input = captured as unknown as {
      runtype?: string;
      args?: string[];
      env: Record<string, string>;
      port?: number;
    } | null;
    expect(input).not.toBeNull();

    // A normal (non-GGUF) model keeps the image entrypoint, so the vLLM flags
    // travel as `args` and no shell is involved.
    expect(input!.runtype).toBe("args");
    // CUDA graph capture and per-request logging cost startup time.
    expect(input!.args).toContain("--enforce-eager");
    expect(input!.args).toContain("--disable-log-requests");
    expect(input!.args).toContain("--model");
    // The port must not travel as an entrypoint argument.
    expect(input!.args).not.toContain("-p");
    expect(input!.port).toBe(8000);
    expect(input!.env.HF_HUB_ENABLE_HF_TRANSFER).toBe("1");
  });

  it("pins the served model name and applies a GGUF launch plan", async () => {
    let captured: {
      runtype?: string;
      args?: string[];
      env: Record<string, string>;
      onstart?: string;
      port?: number;
    } | null = null;
    const fake = {
      async createInstance(input: {
        runtype?: string;
        args?: string[];
        env: Record<string, string>;
        onstart?: string;
        port?: number;
      }) {
        captured = input;
        return 9002;
      },
    } as unknown as VastAiClient;

    const provider = createVastComputeProvider({
      getApiKey: async () => "key",
      getParameterCount: async () => 27e9,
      clientFactory: () => fake,
      getModelPlan: async () => ({
        engine: "vllm" as const,
        image: "vllm/vllm-openai:latest",
        args: [
          "--model",
          "org/model-GGUF:Q4_K_M",
          "--port",
          "8000",
          "--served-model-name",
          "org/model-GGUF",
          "--tokenizer",
          "org/model",
        ],
        env: {},
        onstart: "uv pip install --system vllm-gguf-plugin",
        gguf: true,
        weightsGb: 16,
      }),
    });

    await provider.createInstance(
      {
        offerId: 1,
        gpuName: "RTX 4090",
        gpuRamGb: 24,
        hourlyRateMicroUsd: 120_000,
        expectedWaitMinutes: 3,
        simulated: false,
      },
      { label: "maia:test", modelId: "org/model-GGUF" },
    );

    const input = captured as unknown as {
      runtype?: string;
      args?: string[];
      env: Record<string, string>;
      onstart?: string;
      port?: number;
    };

    // `onstart` is only a shell script under Vast's SSH runtype. With `args` the
    // string was exec'd verbatim and the container died before vLLM started.
    expect(input.runtype).toBe("ssh_direct");
    expect(input.args).toBeUndefined();
    expect(input.onstart).toContain("vllm-gguf-plugin");
    expect(input.onstart).toContain("python3 -m vllm.entrypoints.openai.api_server");

    // vLLM exposes the model as `repo:QUANT`; the chat client sends the
    // catalogue id, so the name has to be pinned.
    expect(input.onstart).toContain("--served-model-name org/model-GGUF");
    expect(input.onstart).toContain("--model org/model-GGUF:Q4_K_M");
    expect(input.onstart).toContain("--tokenizer org/model");
  });

  it("launches a llama.cpp plan with its own image and arguments", async () => {
    let captured: {
      image?: string;
      runtype?: string;
      args?: string[];
      env: Record<string, string>;
      onstart?: string;
    } | null = null;
    const fake = {
      async createInstance(input: {
        image?: string;
        runtype?: string;
        args?: string[];
        env: Record<string, string>;
        onstart?: string;
      }) {
        captured = input;
        return 9100;
      },
    } as unknown as VastAiClient;

    const provider = createVastComputeProvider({
      getApiKey: async () => "key",
      getHfToken: async () => "hf_secret",
      getParameterCount: async () => 27e9,
      clientFactory: () => fake,
      getModelPlan: async () => ({
        engine: "llamacpp" as const,
        image: "ghcr.io/ggml-org/llama.cpp:server-cuda",
        args: [
          "-hf",
          "org/model-GGUF:Q4_K_M",
          "--host",
          "0.0.0.0",
          "--port",
          "8000",
          "--alias",
          "org/model-GGUF",
          "-c",
          "16384",
          "-ngl",
          "999",
          "--jinja",
        ],
        env: { LLAMA_CACHE: "/models" },
        // What the real planner emits: the server plus a watcher that narrates
        // the download, because the engine's own bar never reaches Docker.
        launch: "/app/llama-server -hf org/model-GGUF:Q4_K_M &\npid=$!\necho downloading the model",
        gguf: true,
        quantization: "Q4_K_M",
        weightsGb: 16,
      }),
    });

    await provider.createInstance(
      {
        offerId: 2,
        gpuName: "RTX PRO 6000 Max-Q",
        gpuRamGb: 96,
        hourlyRateMicroUsd: 1_000_000,
        expectedWaitMinutes: 3,
        simulated: false,
      },
      { label: "maia:test", modelId: "org/model-GGUF" },
    );

    const input = captured as unknown as {
      image?: string;
      runtype?: string;
      args?: string[];
      env: Record<string, string>;
      onstart?: string;
    };

    // The plan owns the whole process, so its script is the container command and
    // no `exec` is appended (that would start a second server on the same port).
    expect(input.image).toBe("ghcr.io/ggml-org/llama.cpp:server-cuda");
    expect(input.runtype).toBe("ssh_direct");
    expect(input.args).toBeUndefined();
    expect(input.onstart).toContain("/app/llama-server");
    expect(input.onstart).not.toContain("exec python3");
    expect(input.env.LLAMA_CACHE).toBe("/models");
    // llama.cpp's downloader reads HF_TOKEN; vLLM images read the long name.
    expect(input.env.HF_TOKEN).toBe("hf_secret");
    expect(input.env.HUGGING_FACE_HUB_TOKEN).toBe("hf_secret");
  });

  it("still hands a scriptless llama.cpp plan to the image entrypoint", async () => {
    let captured: { runtype?: string; args?: string[] } | null = null;
    const fake = {
      async createInstance(input: { runtype?: string; args?: string[] }) {
        captured = input;
        return 9101;
      },
    } as unknown as VastAiClient;

    const provider = createVastComputeProvider({
      getApiKey: async () => "key",
      getParameterCount: async () => 7e9,
      clientFactory: () => fake,
      getModelPlan: async () => ({
        engine: "llamacpp" as const,
        image: "ghcr.io/ggml-org/llama.cpp:server-cuda",
        args: ["-hf", "org/model-GGUF:Q4_K_M"],
        env: {},
        gguf: true,
        weightsGb: 4,
      }),
    });

    await provider.createInstance(
      {
        offerId: 3,
        gpuName: "RTX 4090",
        gpuRamGb: 24,
        hourlyRateMicroUsd: 200_000,
        expectedWaitMinutes: 2,
        simulated: false,
      },
      { label: "maia:test", modelId: "org/model-GGUF" },
    );

    expect(captured!.runtype).toBe("args");
    expect(captured!.args?.[0]).toBe("-hf");
  });

  it("sends the port mapping as a Docker flag, where vast.ai expects it", async () => {
    let body: Record<string, unknown> | null = null;
    const http = {
      async request(_path: string, init: RequestInit) {
        body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return new Response(JSON.stringify({ success: true, new_contract: 4242 }), { status: 200 });
      },
    };

    const client = new VastAiClientImpl("key", { client: http as never });
    const instanceId = await client.createInstance({
      offerId: 7,
      image: "vllm/vllm-openai:latest",
      diskGb: 64,
      label: "maia:abc",
      env: { HF_HUB_ENABLE_HF_TRANSFER: "1" },
      args: ["--model", "Qwen/Qwen2.5-7B-Instruct"],
      port: 8000,
    });

    expect(instanceId).toBe(4242);
    expect(body!.env).toBe("-e HF_HUB_ENABLE_HF_TRANSFER=1 -p 8000:8000");
    expect(body!.args).toEqual(["--model", "Qwen/Qwen2.5-7B-Instruct"]);
    expect(body!.runtype).toBe("args");
  });

  it("sends the GGUF startup script with the SSH runtype", async () => {
    let body: Record<string, unknown> | null = null;
    const http = {
      async request(_path: string, init: RequestInit) {
        body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return new Response(JSON.stringify({ success: true, new_contract: 4243 }), { status: 200 });
      },
    };

    const client = new VastAiClientImpl("key", { client: http as never });
    await client.createInstance({
      offerId: 8,
      image: "vllm/vllm-openai:latest",
      diskGb: 64,
      label: "maia:abc",
      env: { HF_HUB_ENABLE_HF_TRANSFER: "1" },
      runtype: "ssh_direct",
      onstart:
        "uv pip install --system vllm-gguf-plugin; exec python3 -m vllm.entrypoints.openai.api_server --model org/m:Q4_K_M",
      port: 8000,
    });

    // `onstart` is a shell script only under Vast's SSH entrypoint; with the args
    // runtype it was exec'd verbatim and killed the container.
    expect(body!.runtype).toBe("ssh_direct");
    expect(String(body!.onstart)).toContain("vllm-gguf-plugin");
    expect(body!.args).toBeUndefined();
  });

  it("reads a single instance through the wrapper the API actually returns", async () => {
    // `GET /api/v0/instances/{id}/` answers `{"instances": {…}}`. Treating the
    // wrapper as the instance left every field undefined, so a machine that was
    // already serving looked like it had never reported in — and was released
    // while vast.ai kept billing for it.
    const http = {
      async request() {
        return new Response(
          JSON.stringify({
            instances: {
              id: 42,
              actual_status: null,
              cur_state: "running",
              public_ipaddr: "203.0.113.9",
              ports: { "8000/tcp": [{ HostIp: "203.0.113.9", HostPort: "41000" }] },
            },
          }),
          { status: 200 },
        );
      },
    };

    const client = new VastAiClientImpl("key", { client: http as never });
    const instance = await client.getInstance(42);

    expect(instance.id).toBe(42);
    expect(instance.cur_state).toBe("running");
    expect(readMappedPort(instance)).toBe(41000);
  });

  it("fetches instance logs through the signed result URL", async () => {
    const requests: Array<{ path: string; body: unknown }> = [];
    const http = {
      async request(path: string, init: RequestInit) {
        requests.push({ path, body: JSON.parse(String(init.body)) as unknown });
        return new Response(JSON.stringify({ result_url: "https://storage.example/logs.txt" }), {
          status: 200,
        });
      },
    };

    const fetched: string[] = [];
    const client = new VastAiClientImpl("key", {
      client: http as never,
      fetchImpl: (async (url: string) => {
        fetched.push(url);
        return new Response("Traceback: no safetensors weights found", { status: 200 });
      }) as unknown as typeof fetch,
    });

    const logs = await client.getInstanceLogs(1234);

    expect(requests[0]?.path).toBe("/api/v0/instances/request_logs/1234/");
    expect(requests[0]?.body).toEqual({ tail: "200" });
    expect(fetched[0]).toBe("https://storage.example/logs.txt");
    expect(logs).toContain("no safetensors weights found");
  });

  it("returns null instead of throwing when logs are unavailable", async () => {
    const http = {
      async request() {
        return new Response(JSON.stringify({}), { status: 200 });
      },
    };

    const client = new VastAiClientImpl("key", { client: http as never });

    await expect(client.getInstanceLogs(1)).resolves.toBeNull();
  });

  it("reads the published port from every shape vast.ai has used", () => {
    expect(readMappedPort({ ports: { "8000/tcp": [{ HostPort: "31234" }] } })).toBe(31234);
    expect(readMappedPort({ ports: { "8000": [{ HostPort: 40000 }] } })).toBe(40000);
    expect(readMappedPort({ ports: { "8000/tcp": [] } })).toBeNull();
    expect(readMappedPort({})).toBeNull();
  });

  it("skips machines the shared reputation marks unstable and prefers known-good ones", async () => {
    const offers = [
      // cheapest, but this machine failed to start for another workspace
      {
        id: 1,
        machine_id: 111,
        gpu_name: "RTX 3090",
        gpu_ram: 24_576,
        dph_total: 0.1,
        rentable: true,
        compute_cap: 860,
        inet_down: 2000,
        inet_up: 900,
        disk_bw: 1200,
      },
      // unknown machine
      {
        id: 2,
        machine_id: 222,
        gpu_name: "RTX 3090",
        gpu_ram: 24_576,
        dph_total: 0.12,
        rentable: true,
        compute_cap: 860,
        inet_down: 2000,
        inet_up: 900,
        disk_bw: 1200,
      },
      // known good, slightly more expensive: wins
      {
        id: 3,
        machine_id: 333,
        gpu_name: "L40S",
        gpu_ram: 48_000,
        dph_total: 0.2,
        rentable: true,
        compute_cap: 890,
        inet_down: 2000,
        inet_up: 900,
        disk_bw: 1200,
      },
    ];

    const reputations = new Map([
      [
        111,
        {
          machineId: 111,
          gpuName: "RTX 3090",
          status: "unstable" as const,
          successes: 0,
          failures: 2,
          lastSuccessAt: null,
          lastFailureAt: "2026-11-04T17:37:00.000Z",
          lastError: "failed to inject CDI devices",
          updatedAt: "2026-11-04T17:37:00.000Z",
        },
      ],
      [
        333,
        {
          machineId: 333,
          gpuName: "L40S",
          status: "good" as const,
          successes: 4,
          failures: 0,
          lastSuccessAt: "2026-11-04T17:00:00.000Z",
          lastFailureAt: null,
          lastError: null,
          updatedAt: "2026-11-04T17:00:00.000Z",
        },
      ],
    ]);

    const fake = { searchOffers: async () => offers } as unknown as VastAiClient;
    const provider = createVastComputeProvider({
      getApiKey: async () => "key",
      getParameterCount: async () => 7.6e9,
      clientFactory: () => fake,
      getReputations: async () => reputations,
    });

    const offer = await provider.findOffer({ modelId: "Qwen/Qwen2.5-7B-Instruct" });

    expect(offer?.offerId).toBe(3);
    expect(offer?.machineId).toBe(333);
  });

  it("reports and clears verdicts through the shared service", async () => {
    const reported: Array<{ machineId: number | null; outcome: string }> = [];
    const fake = { searchOffers: async () => [] } as unknown as VastAiClient;
    const provider = createVastComputeProvider({
      getApiKey: async () => "key",
      getParameterCount: async () => 7.6e9,
      clientFactory: () => fake,
      reportOutcome: async (input) => {
        reported.push({ machineId: input.machineId, outcome: input.outcome });
      },
    });

    await provider.reportOutcome?.({
      machineId: 111,
      gpuName: "RTX 3090",
      outcome: "failure",
      failureReason: "container_start",
      elapsedMs: 1200,
    });

    expect(reported).toEqual([{ machineId: 111, outcome: "failure" }]);
  });

  it("accepts a provider mapping that appears after the old missing-port timeout", async () => {
    let clock = 0;
    let polls = 0;
    const fake = {
      async getInstance() {
        polls += 1;
        return {
          id: 7,
          actual_status: "running",
          public_ipaddr: "203.0.113.201",
          ports: polls <= 5 ? null : { "8000/tcp": [{ HostIp: "0.0.0.0", HostPort: "61490" }] },
        };
      },
    } as unknown as VastAiClient;
    const fetchImpl = vi.fn(async (url: string) => {
      if (url !== "http://203.0.113.201:61490/v1/chat/completions") {
        throw new Error(`Unexpected inference endpoint: ${url}`);
      }

      return new Response(
        JSON.stringify({ choices: [{ message: { role: "assistant", content: "" } }] }),
        { status: 200 },
      );
    });

    const provider = createVastComputeProvider({
      getApiKey: async () => "key",
      getParameterCount: async () => 7.6e9,
      clientFactory: () => fake,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      pollIntervalMs: 30_000,
      now: () => clock,
      pause: async (ms: number) => {
        clock += ms;
      },
    });

    const statuses: string[] = [];
    await provider.waitUntilReady(7, 5 * 60_000, (update) => statuses.push(update.status));

    expect(clock).toBeGreaterThan(90_000);
    expect(statuses).toContain("serving");
    expect(provider.resolveEndpoint(7)).toEqual({ host: "203.0.113.201", port: 61490 });
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://203.0.113.201:61490/v1/chat/completions",
      expect.anything(),
    );
  });

  it("reports missing-mapping boot progress without timing out on the old port threshold", async () => {
    let clock = 0;
    const fake = {
      async getInstance() {
        return { id: 13, actual_status: "running", public_ipaddr: "203.0.113.13", ports: null };
      },
      async getInstanceLogs() {
        return `llama_model_loader: downloading model… ${Math.floor(clock / 30_000)}%`;
      },
    } as unknown as VastAiClient;
    const provider = createVastComputeProvider({
      getApiKey: async () => "key",
      getParameterCount: async () => 7.6e9,
      clientFactory: () => fake,
      pollIntervalMs: 30_000,
      logIntervalMs: 30_000,
      progressIntervalMs: 30_000,
      phaseReportIntervalMs: 30_000,
      runningQuietWindowMs: 10 * 60_000,
      readyTimeoutMs: 60_000,
      now: () => clock,
      pause: async (ms: number) => {
        clock += ms;
        if (clock > 120_000) {
          throw new Error("test-stop");
        }
      },
    });

    const messages: Array<string | null> = [];
    const statuses: string[] = [];
    await expect(
      provider.waitUntilReady(13, 5 * 60_000, (update) => {
        messages.push(update.message);
        statuses.push(update.status);
      }),
    ).rejects.toThrow("test-stop");

    expect(clock).toBeGreaterThan(90_000);
    expect(messages.some((message) => message?.includes("downloading the model"))).toBe(true);
    expect(statuses).toContain("ceiling");
  });

  it("honors fatal log evidence while no port mapping is reported", async () => {
    const fake = {
      async getInstance() {
        return { id: 14, actual_status: "running", public_ipaddr: "203.0.113.14", ports: null };
      },
      async getInstanceLogs() {
        return "Engine core initialization failed";
      },
    } as unknown as VastAiClient;
    const provider = createVastComputeProvider({
      getApiKey: async () => "key",
      getParameterCount: async () => 7.6e9,
      clientFactory: () => fake,
      pollIntervalMs: 5,
    });

    await expect(provider.waitUntilReady(14, 5_000)).rejects.toMatchObject({
      releaseReason: "model_load_failed",
    });
  });

  it("keeps waiting past the old 20-minute mark while a started container downloads", async () => {
    // Reproduces a real boot: the container is up at 11 s, then the host spends
    // 26 minutes pulling the image and 15 GB of weights with no status change.
    // The old fixed cap released that GPU mid-download.
    let clock = 0;
    const fake = {
      async getInstance() {
        return {
          id: 9,
          actual_status: "running",
          status_msg: "Pulling the container image and starting it",
          public_ipaddr: "203.0.113.11",
          ports: { "8000/tcp": [{ HostIp: "0.0.0.0", HostPort: "40200" }] },
        };
      },
      // The tail moves while the weights download; that is the progress signal
      // a provider status line cannot give (FR-003).
      async getInstanceLogs() {
        const percent = Math.min(99, Math.floor((clock / (26 * 60_000)) * 100));
        return `llama_model_loader: downloading model… ${percent}%`;
      },
    } as unknown as VastAiClient;

    const fetchImpl = vi.fn(async (url: string) => {
      // The model server only answers once the weights are loaded.
      if (clock < 26 * 60_000) {
        throw new Error("ECONNREFUSED");
      }

      // One token is the proof of readiness, not a health page.
      return url.endsWith("/v1/chat/completions")
        ? new Response(
            JSON.stringify({ choices: [{ message: { role: "assistant", content: "" } }] }),
            { status: 200 },
          )
        : new Response("ok", { status: 200 });
    });

    const provider = createVastComputeProvider({
      getApiKey: async () => "key",
      getParameterCount: async () => 7.6e9,
      clientFactory: () => fake,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      readyTimeoutMs: 40 * 60_000,
      pollIntervalMs: 5_000,
      now: () => clock,
      pause: async (ms: number) => {
        clock += ms;
      },
    });

    const statuses: string[] = [];
    await provider.waitUntilReady(9, 40 * 60_000, (update) => statuses.push(update.status));

    expect(statuses).toContain("serving");
    expect(clock).toBeGreaterThan(20 * 60_000);
    expect(clock).toBeLessThanOrEqual(40 * 60_000);
  });

  it("reports the ceiling instead of releasing a model that never serves", async () => {
    let clock = 0;
    const fake = {
      async getInstance() {
        return {
          id: 10,
          actual_status: "running",
          public_ipaddr: "203.0.113.12",
          ports: { "8000/tcp": [{ HostIp: "0.0.0.0", HostPort: "40201" }] },
        };
      },
    } as unknown as VastAiClient;

    const provider = createVastComputeProvider({
      getApiKey: async () => "key",
      getParameterCount: async () => 7.6e9,
      clientFactory: () => fake,
      fetchImpl: (async () => {
        throw new Error("ECONNREFUSED");
      }) as unknown as typeof fetch,
      readyTimeoutMs: 40 * 60_000,
      reminderIntervalMs: 30 * 60_000,
      // Keep the quiet windows out of the way: this test is about the ceiling.
      quietWindowMs: 3 * 60 * 60_000,
      runningQuietWindowMs: 3 * 60 * 60_000,
      pollIntervalMs: 5_000,
      now: () => clock,
      // The test stops the loop itself: the product never releases on a clock,
      // so there is no rejection to assert on (FR-037).
      pause: async (ms: number) => {
        clock += ms;
        if (clock > 100 * 60_000) {
          throw new Error("test-stop");
        }
      },
    });

    const statuses: string[] = [];
    await expect(
      provider.waitUntilReady(10, 40 * 60_000, (update) => statuses.push(update.status)),
    ).rejects.toThrow(/test-stop/);

    // Reported at the ceiling and again on the reminder cadence, and the loop
    // kept running in between — nothing was released.
    expect(statuses.filter((status) => status === "ceiling").length).toBeGreaterThanOrEqual(2);
    expect(clock).toBeGreaterThan(40 * 60_000);
  });

  it("reports progress while a quiet boot loads its weights", async () => {
    // vLLM binds its port only after loading the weights: a 27B model looks
    // dead for many minutes unless the wait keeps saying something.
    let clock = 0;
    const fake = {
      async getInstance() {
        return {
          id: 12,
          actual_status: "running",
          public_ipaddr: "203.0.113.20",
          ports: { "8000/tcp": [{ HostIp: "0.0.0.0", HostPort: "40300" }] },
        };
      },
    } as unknown as VastAiClient;

    const provider = createVastComputeProvider({
      getApiKey: async () => "key",
      getParameterCount: async () => 27e9,
      clientFactory: () => fake,
      fetchImpl: (async (url: string) => {
        if (clock < 6 * 60_000) {
          throw new Error("ECONNREFUSED");
        }

        return String(url).endsWith("/v1/chat/completions")
          ? new Response(
              JSON.stringify({ choices: [{ message: { role: "assistant", content: "" } }] }),
              { status: 200 },
            )
          : new Response("ok", { status: 200 });
      }) as unknown as typeof fetch,
      readyTimeoutMs: 40 * 60_000,
      pollIntervalMs: 5_000,
      progressIntervalMs: 60_000,
      now: () => clock,
      pause: async (ms: number) => {
        clock += ms;
      },
    });

    const reports: number[] = [];
    await provider.waitUntilReady(12, 40 * 60_000, (update) => reports.push(update.elapsedMs));

    // Several ticks over six quiet minutes, not one line at the start only.
    expect(reports.length).toBeGreaterThanOrEqual(6);
    expect(reports.some((elapsed) => elapsed >= 3 * 60_000)).toBe(true);
  });

  it("fails fast when the host never starts the container", async () => {
    let clock = 0;
    const fake = {
      async getInstance() {
        return { id: 11, actual_status: "scheduling", status_msg: "scheduling" };
      },
    } as unknown as VastAiClient;

    const provider = createVastComputeProvider({
      getApiKey: async () => "key",
      getParameterCount: async () => 7.6e9,
      clientFactory: () => fake,
      readyTimeoutMs: 40 * 60_000,
      stallTimeoutMs: 15 * 60_000,
      pollIntervalMs: 5_000,
      now: () => clock,
      pause: async (ms: number) => {
        clock += ms;
      },
    });

    await expect(provider.waitUntilReady(11, 40 * 60_000)).rejects.toThrow(
      /did not start the container within 15 min/,
    );
    expect(clock).toBeLessThan(20 * 60_000);
  });

  it("treats a host that never reports in as retryable but not as unstable", async () => {
    let clock = 0;
    const fake = {
      async getInstance() {
        return { id: 11, actual_status: "unknown", status_msg: "" };
      },
    } as unknown as VastAiClient;

    const provider = createVastComputeProvider({
      getApiKey: async () => "key",
      getParameterCount: async () => 7.6e9,
      clientFactory: () => fake,
      readyTimeoutMs: 40 * 60_000,
      pollIntervalMs: 30_000,
      now: () => clock,
      pause: async (ms: number) => {
        clock += ms;
      },
    });

    const failure: unknown = await provider
      .waitUntilReady(11, 40 * 60_000)
      .catch((error: unknown) => error);

    expect((failure as Error).message).toMatch(/never became visible \(unknown\)/);
    // The request was fine, the host was not: another GPU is worth a try…
    expect(provider.isRetryableStartup?.(failure)).toBe(true);
    // …but a timeout is not a verdict that should blacklist the machine.
    expect(provider.isUnrecoverable?.(failure)).toBe(false);
    // Auth and network errors repeat on every host, so they must not burn retries.
    expect(provider.isRetryableStartup?.(new Error("401 invalid api key"))).toBe(false);
  });

  it("reports the endpoint once the model is actually served", async () => {
    const fake = {
      async getInstance() {
        return {
          id: 8,
          actual_status: "running",
          public_ipaddr: "203.0.113.10",
          ports: { "8000/tcp": [{ HostIp: "0.0.0.0", HostPort: "40123" }] },
        };
      },
    } as unknown as VastAiClient;

    const fetchImpl = vi.fn(async (url: string) => {
      // Readiness is one produced token; the health page is not asked any more.
      void url;
      return new Response(
        JSON.stringify({ choices: [{ message: { role: "assistant", content: "" } }] }),
        { status: 200 },
      );
    });

    const provider = createVastComputeProvider({
      getApiKey: async () => "key",
      getParameterCount: async () => 0.5e9,
      clientFactory: () => fake,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      pollIntervalMs: 5,
    });

    const statuses: string[] = [];
    await provider.waitUntilReady(8, 5_000, (update) => statuses.push(update.status));

    expect(statuses).toContain("serving");
    expect(provider.resolveEndpoint(8)).toEqual({ host: "203.0.113.10", port: 40123 });
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://203.0.113.10:40123/v1/chat/completions",
      expect.anything(),
    );
  });
});

describe("vLLM streaming", () => {
  const sse = [
    'data: {"choices":[{"delta":{"reasoning_content":"thinking "}}]}',
    'data: {"choices":[{"delta":{"content":"Hello"}}]}',
    'data: {"choices":[{"delta":{"content":" world"}}]}',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"completion_tokens":7}}',
    "data: [DONE]",
    "",
  ].join("\n");

  it("parses SSE payloads and skips DONE", async () => {
    const body = new Response(sse).body;
    expect(body).not.toBeNull();

    const chunks: string[] = [];
    for await (const chunk of parseSseStream(body!)) {
      chunks.push(chunk);
    }

    expect(chunks).toHaveLength(5);
    expect(parseChunk("[DONE]")).toBeNull();
    expect(parseChunk(chunks[1]!)).toMatchObject({
      choices: [{ delta: { content: "Hello" } }],
    });
  });

  it("streams reasoning and content separately and counts tokens", async () => {
    const runtime = createVllmRuntime({
      resolveEndpoint: () => ({ host: "203.0.113.5", port: 32_100 }),
      fetchImpl: (async () => new Response(sse)) as typeof fetch,
    });

    const deltas: Array<[string, string]> = [];
    const result = await runtime.stream({
      sessionId: "s1",
      modelId: "Qwen/Qwen2.5-7B-Instruct",
      instanceId: 1,
      messages: [{ role: "user", content: "hi" }],
      signal: new AbortController().signal,
      onDelta: (kind, text) => deltas.push([kind, text]),
    });

    expect(deltas).toEqual([
      ["reasoning", "thinking "],
      ["content", "Hello"],
      ["content", " world"],
    ]);
    expect(result).toEqual({ tokens: 7, tokensReliable: true, text: "Hello world" });
  });

  it("marks estimated token counts as unreliable for contribution", async () => {
    const runtime = createVllmRuntime({
      resolveEndpoint: () => ({ host: "203.0.113.5", port: 32_100 }),
      fetchImpl: (async () =>
        new Response(
          'data: {"choices":[{"delta":{"content":"Hello"}}]}\ndata: [DONE]\n',
        )) as typeof fetch,
    });

    const result = await runtime.stream({
      sessionId: "s1",
      modelId: "Qwen/Qwen2.5-7B-Instruct",
      instanceId: 1,
      messages: [{ role: "user", content: "hi" }],
      signal: new AbortController().signal,
      onDelta: () => undefined,
    });

    expect(result.tokens).toBeGreaterThan(0);
    expect(result.tokensReliable).toBe(false);
  });

  it("fails clearly when the instance endpoint is gone", async () => {
    const runtime = createVllmRuntime({ resolveEndpoint: () => null });

    await expect(
      runtime.stream({
        sessionId: "s1",
        modelId: "m",
        instanceId: 1,
        messages: [{ role: "user", content: "hi" }],
        signal: new AbortController().signal,
        onDelta: () => undefined,
      }),
    ).rejects.toThrow(/not reachable/);
  });

  it("explains a 404 as a model without a chat endpoint", async () => {
    // Exactly what a vLLM server for an embedding model answers.
    const runtime = createVllmRuntime({
      resolveEndpoint: () => ({ host: "203.0.113.5", port: 32_100 }),
      fetchImpl: (async () =>
        new Response(JSON.stringify({ detail: "Not Found" }), { status: 404 })) as typeof fetch,
    });

    await expect(
      runtime.stream({
        sessionId: "s1",
        modelId: "BAAI/bge-small-en-v1.5",
        instanceId: 1,
        messages: [{ role: "user", content: "hi" }],
        signal: new AbortController().signal,
        onDelta: () => undefined,
      }),
    ).rejects.toThrow(/no chat endpoint \(HTTP 404\)/);
  });

  it("explains a 400 as a model without a chat template", async () => {
    // Exactly what vLLM answers for a base model such as openai-community/gpt2.
    const runtime = createVllmRuntime({
      resolveEndpoint: () => ({ host: "203.0.113.5", port: 32_100 }),
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            error: {
              message:
                "As of transformers v4.44, default chat template is no longer allowed, so you must provide a chat template if the tokenizer does not define one.",
            },
          }),
          { status: 400 },
        )) as typeof fetch,
    });

    await expect(
      runtime.stream({
        sessionId: "s1",
        modelId: "openai-community/gpt2",
        instanceId: 1,
        messages: [{ role: "user", content: "hi" }],
        signal: new AbortController().signal,
        onDelta: () => undefined,
      }),
    ).rejects.toThrow(/defines no chat template \(HTTP 400\)/);
  });
});
