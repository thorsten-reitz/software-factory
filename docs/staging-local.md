# Exercise staging without external access

Use the [recording provider](../runner/staging-local.ts) on the independent rehearsal worker. It creates files only below its dedicated private root. It never invokes GitHub, a cloud service, a shell or a container engine. It does not resolve credentials. Every result is a simulation of staging.

## Onboard once

Choose a new absolute canonical directory on the worker. Its parent must exist. Restrict access to the worker account. The worker creates the directory with owner-only permissions if needed. Do not share this directory with the candidate, another service or a backup source.

Use `provider: "local"`, a target starting with `staging-`, `boundary: "offline"`, `credential: "recording"`, `fixture: "synthetic"`, `maxCostCents: 0` and `requiredCI: ["isolation"]` in the approved rehearsal profile. Use the synthetic [component inventories](../runner/supervised-compatibility-fixture.ts) for the exact v0.6.0 or v0.6.2 baseline and v0.7.0 candidate. The baseline commits are pinned to the tagged sources. The build digests and candidate commit identify recording fixtures only. The provider reserves `legacy-demo/eligible` for the independent job.

## What is exercised

1. The controller checks the CI evidence. The local provider independently compares the recording inventory, fixed offline scope and free storage. The provider and controller use the same clock.
2. Provision a fresh synthetic installation per run with its own workspace, protected queue, handover reservation, witnessed approval, independent witness directory, previous session, attempt and result. Hold intake. Verify that the queue and recorded attempts have drained.
3. Capture a signed encrypted [recovery point](../runner/supervised-backup.ts) with disposable keys. Keep custody material outside the captured tree. Switch the three simulated components to the exact reviewed fixture and reopen the state after restart. Restore into a fresh, fenced sibling directory and check the protected records against the original. The live source of the recording remains unchanged.
4. Roll back the simulated software while still held. Check the repository pause and independent enforced policy before and after the switch. Admit one eligible Legacy check through the local gate and record a completed attempt. The protected pickup count stays zero. See [real staging verification](supervised-compatibility.md) for the separate operator checks.
5. Fence further operations, revoke the temporary decryption key and remove only the owned disposable instance. Retain the operation IDs and receipts on the worker and the private observations on the controller. A receipt contains references, never archive bytes, private keys or prompts.

## Restart and recovery

Reopen the same worker root after a restart. A repeated operation with the same identity reads its stored result. An intent without a verified result remains uncertain. Reconcile ownership before any cleanup. A replaced directory, link or mismatched binding requires investigation. Never delete an intent to turn an uncertain operation into a fresh request. A failed restore must remain fenced. Do not promote its copy or use it to resume work.

Run the local verification from the repository with Node 24 and a writable temporary directory.

```sh
node --test runner/staging-local.test.ts runner/supervised-compatibility.test.ts runner/workbench-release-upgrade.test.ts
```

The tests reopen the provider after each operation, replay the same requests and verify that both baseline paths retain the original evidence. They cover invalid credentials, wrong targets, mixed images, missing CI, damaged recovery data and foreign ownership. Real host provisioning, running binary identities and external cost reconciliation require a separately authorised pool rehearsal.
