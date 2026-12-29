# Start a Workbench host without Claude credentials

The IONOS pilot in [#301](https://github.com/thorsten-reitz/software-factory/issues/301) covers cited Ask on a saved issue. Live qualification is pending. Keep assistance disabled until the staging owner has approved the host, paying account, limit and qualification run. Starting the service alone cannot qualify a model.

## Separate engineering from assistance

1. Follow [Install disabled](workbench-installed.md#install-disabled) for the history witness, assistant unit, admin issue reader and protected directories. Keep `workbenchAssistant.enabled` false. Record the release, `sudo factory-admin workspace routes` and effective unit settings. Drain existing jobs before changing engineering access.
2. On a host without Claude, set the top-level boolean `"legacyEngineering": false` in `/etc/software-factory/config.json` and restart the runner. Keep its mode 0600 `secrets.env` file even when empty. No Claude token or dummy value is needed. The runner still checks its Docker image and GitHub connection. Keep the existing policy settings, mandates and GitHub authentication.
3. Verify that engineering is unavailable and that users can edit locally. A runner started with engineering off holds new and resumed Legacy jobs until restart, including after a config reload. With the setting omitted or true, the runner retains its Claude credential check. Choose that mode only for separately authorised engineering. Selecting an assistant provider never enables engineering.

## Bind only the assistant

For the IONOS-only service, use the [credential drop-in](../deploy/workbench-ionos.conf) below. It clears the base unit's Anthropic binding before adding `workbench-ionos-key`. Provision this name through the host's secure systemd encrypted credential procedure in `/etc/credstore.encrypted/`. Keep the value out of arguments, config, logs, environment files, job credentials and backups. Review all drop-ins for additional bindings.

```sh
cd /opt/software-factory
unit=/etc/systemd/system/software-factory-assistant.service.d
install -d -o root -g root -m 0755 "$unit"
install -o root -g root -m 0644 deploy/workbench-ionos.conf "$unit/10-workbench-ionos.conf"
systemctl daemon-reload
systemctl cat software-factory-assistant.service
```

Start with empty `models.json`, `profiles.json` and `owners.json` lists on a fresh host. Follow [Qualify cited Ask on IONOS](ionos-workbench.md) for the preset, evidence checklist, mandatory shared account and issue approvals. Existing Anthropic installations can keep the original unit and configuration. There is no automatic provider switch.

For separately approved staging qualification only, use the [host opt-in](workbench-installed.md#enable-and-check) with `workbenchAssistant.provider` set to `ionos`, the matching staging target and the reviewed project generation and members. Start only `software-factory-assistant.service`. Confirm the preset is visible in Admin and the unqualified model is unavailable in Workbench. Keep contributor access held through live qualification, explicit activation, [deployment eligibility](deployment-eligibility.md) and [issue owner review](workbench-installed-authority.md). A missing key, failed test or inactive revision must leave Ask unavailable. Never use an offline result to authorise a live provider.

## Roll back

Set `workbenchAssistant.enabled` false, stop the assistant, reconcile outstanding sends against history and preserve all receipts and checkpoints. Remove only the IONOS drop-in, withdraw the binding and reload systemd. Keep assistance off until an independently approved configuration is ready. Verify local editing and the engineering route. Leave `legacyEngineering` false on a Claude-free host. To restore Legacy, provision its separate credential, restore the reviewed setting and restart the runner. Stop the runner before reverting to a release that predates the opt-out.
