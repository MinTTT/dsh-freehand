# Checkpoint cache benchmark task

This is a compact Harbor-style coding task for comparing Standard DSH, shell-only Freehand, and Freehand PTC.

The workspace contains a deliberately noisy test command and three defects involving revision isolation, expiration boundaries, and concurrent restoration. `grader.mjs` stays outside the workspace during a benchmark run and applies additional hidden checks after the agent finishes.

The intended pilot uses the same workspace snapshot for every condition and records task success separately from token and tool metrics.
