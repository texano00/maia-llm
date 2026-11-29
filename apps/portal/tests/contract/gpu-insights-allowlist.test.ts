import { describe, expect, it } from "vitest";
import {
  gpuPerformanceSampleSchema as sharedSampleSchema,
  gpuPerformanceSampleRecordSchema as sharedRecordSchema,
  deriveTokensPerMinute as deriveSharedTokensPerMinute,
  failureReasonSchema as sharedFailureReasonSchema,
  gpuReportSchema as sharedReportSchema,
} from "@maia/contracts";
import {
  gpuPerformanceSampleSchema as portalSampleSchema,
  gpuPerformanceSampleRecordSchema as portalRecordSchema,
  deriveTokensPerMinute as derivePortalTokensPerMinute,
  failureReasonSchema as portalFailureReasonSchema,
} from "../../src/gpu-insights-contract";
import { gpuReportSchema as portalReportSchema } from "../../src/reputation-contract";

const VALID_SAMPLE = {
  machineId: 63158824,
  gpuName: "RTX 3090",
  modelType: "text",
  parameterBand: "8-14B",
  runtime: "llamacpp",
  quantizationBand: "q4",
  contextBand: "8-32k",
  outputTokens: 12_000,
  generationMs: 60_000,
  occurredAt: "2026-11-29T11:52:48.000Z",
};

describe("GPU insights contracts", () => {
  it("keeps the portal and shared sample schemas structurally aligned", () => {
    expect(Object.keys(portalSampleSchema.shape).sort()).toEqual(
      Object.keys(sharedSampleSchema.shape).sort(),
    );
    expect(portalFailureReasonSchema.options).toEqual(sharedFailureReasonSchema.options);
  });

  it("accepts a normalized performance sample in both contracts", () => {
    expect(sharedSampleSchema.safeParse(VALID_SAMPLE).success).toBe(true);
    expect(portalSampleSchema.safeParse(VALID_SAMPLE).success).toBe(true);
  });

  it("derives positive finite tokens per minute from output and generation time", () => {
    const expected = (VALID_SAMPLE.outputTokens * 60_000) / VALID_SAMPLE.generationMs;
    expect(deriveSharedTokensPerMinute(VALID_SAMPLE)).toBe(expected);
    expect(derivePortalTokensPerMinute(VALID_SAMPLE)).toBe(expected);
    expect(
      sharedRecordSchema.safeParse({ ...VALID_SAMPLE, tokensPerMinute: expected }).success,
    ).toBe(true);
    expect(
      portalRecordSchema.safeParse({ ...VALID_SAMPLE, tokensPerMinute: expected * 2 }).success,
    ).toBe(false);
  });

  it.each([
    "accountId",
    "installationId",
    "sessionId",
    "conversationId",
    "prompt",
    "response",
    "rawModelId",
    "apiKey",
    "ipAddress",
    "host",
  ])("rejects unapproved sample field %s", (key) => {
    expect(sharedSampleSchema.safeParse({ ...VALID_SAMPLE, [key]: "private" }).success).toBe(false);
    expect(portalSampleSchema.safeParse({ ...VALID_SAMPLE, [key]: "private" }).success).toBe(false);
  });

  it("requires a closed failure reason and a nonnegative elapsed duration", () => {
    const validFailure = {
      outcome: "failure",
      gpuName: "RTX 3090",
      failureReason: "not_running_timeout",
      elapsedMs: 900_000,
    };

    expect(sharedReportSchema.safeParse(validFailure).success).toBe(true);
    expect(portalReportSchema.safeParse(validFailure).success).toBe(true);
    expect(
      sharedReportSchema.safeParse({ ...validFailure, failureReason: "provider said no" }).success,
    ).toBe(false);
    expect(portalReportSchema.safeParse({ ...validFailure, elapsedMs: -1 }).success).toBe(false);
  });

  it("requires null failure metadata on success", () => {
    const success = {
      outcome: "success",
      gpuName: "RTX 3090",
      failureReason: null,
      elapsedMs: null,
    };
    expect(sharedReportSchema.safeParse(success).success).toBe(true);
    expect(portalReportSchema.safeParse(success).success).toBe(true);
    expect(sharedReportSchema.safeParse({ ...success, failureReason: "no_progress" }).success).toBe(
      false,
    );
  });
});
