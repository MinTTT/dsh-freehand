# Benchmark tasks

Microsoft FreeHand uses Harbor for isolated task environments, evaluator execution, and resource limits. The checkpoint-cache task follows Harbor's task format and can be run locally while the DSH adapter is being developed.

The task is intentionally small. Its workspace contains three interacting defects in revision isolation, expiry boundaries, and concurrent loading. The visible test emits repeated failures to create realistic diagnosis pressure. The hidden grader checks additional edge cases and remains outside the agent workspace during local runs.

## Task layout

- `tasks/checkpoint-cache/task.toml` defines Harbor metadata and limits.
- `tasks/checkpoint-cache/instruction.md` is the agent instruction.
- `tasks/checkpoint-cache/environment/Dockerfile` defines the task image.
- `tasks/checkpoint-cache/workspace/` is the agent workspace.
- `tasks/checkpoint-cache/tests/test.sh` writes the Harbor reward.
- `tasks/checkpoint-cache/tests/grader.mjs` runs hidden checks.

## Pilot policy

Start with one trial per model and surface. Run three repetitions per condition after the task and evaluator remain stable. Keep the task workspace identical across conditions and record the model route, reasoning effort, token usage, cache reads, outer tool calls, nested PTC calls, elapsed time, and reward.
