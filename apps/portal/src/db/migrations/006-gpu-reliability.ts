import type { Migration } from "../migrate.js";

export const gpuReliability: Migration = {
  id: 6,
  name: "gpu-reliability",
  statements: () => [
    `ALTER TABLE gpu_reports ADD COLUMN failure_reason TEXT NULL
      CHECK (failure_reason IS NULL OR failure_reason IN
        ('not_running_timeout', 'instance_terminal', 'container_start',
         'no_progress', 'other_startup_failure'))`,
    `ALTER TABLE gpu_reports ADD COLUMN elapsed_ms INTEGER NULL
      CHECK (elapsed_ms IS NULL OR elapsed_ms >= 0)`,
    "UPDATE gpu_reports SET error = NULL",
    "UPDATE gpu_machines SET last_error = NULL",
  ],
};
