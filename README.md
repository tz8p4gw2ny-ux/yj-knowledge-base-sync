# YJ Knowledge base sync

Download approved documents from an authorized enterprise knowledge base for offline use in Obsidian. The plugin checks permissions on the connected server, downloads changed files, and can verify that a local document still matches the server's approved copy.

## Requirements

- Obsidian 1.11.4 or newer. The plugin supports desktop and mobile.
- A compatible knowledge-base server and an account with access to at least one published library. Your organization or server administrator provides both. The plugin has no subscription fee. Your server provider may have separate charges.
- A new local vault for each server account and library. A vault is bound to its selected library and directory layout after its first connection.

## Connect and sync

1. Install and enable the plugin in a new local vault.
2. Open its settings and select **登录并同步** (Sign in and sync). Enter the trusted server address and your account credentials. If your administrator provided a connection profile, select **导入连接配置** (Import connection profile) first. See [the example profile](docs/connection.example.json).
3. Select an authorized library and click **连接并同步** (Connect and sync). The default destination is **正式资料** (Approved documents). Select **保留原库目录** (Keep source layout) before connecting if the published documents use links rooted at the original vault.
4. Select **立即同步** (Sync now) to check manually. The plugin also checks on startup, at one-minute intervals while visible, and when it detects a return to the foreground or network connectivity.

The interface currently uses Simplified Chinese. On supported servers, **查看分级授权** (View permissions) shows your library access and any available grant records. Administrators can open the server workbench for publishing and approvals. The plugin does not send document uploads or workbench mutations.

## Local files

- Changes are checked using the server's revision and each document's SHA-256 digest. Only new or changed content is downloaded. The current permission scope is checked online before each sync.
- Renamed, withdrawn, and locally edited files are retained by default in **本地保留** (Local copies). Settings for each case can be changed independently. Removing an old path follows Obsidian's deletion preference. Choosing to overwrite a local edit omits the backup.
- A user who loses access can no longer fetch new copies. Files already downloaded for offline use remain on the device. Manage those copies using your organization's policy.
- Open an approved document and run **核验当前文件的正式出处** (Verify approved source) to check its path and fingerprint against the server. Copying the result is an explicit action.

## Account, network, and privacy

The plugin connects to the compatible server you enter or import. It uses that server to sign in and out, list authorized libraries, check access and revisions, download documents, and retrieve grant data where supported. The optional workbench opens on the same server in your browser and uses its own sign-in. No server is bundled or selected by default.

The server receives the login credentials during sign-in and issues a session token. The password is not saved by the plugin. The session token is kept in Obsidian's SecretStorage, and the vault's plugin settings store the server address, account name, selected library, file index, and preferences. Downloaded documents are stored in the current vault. The plugin reads a profile file only when you select it, or reads optional local profile and logo files in its own settings directory. It includes no client telemetry, advertising, analytics, or self-updater.

Use HTTPS for regular use. A user may explicitly confirm an HTTP connection for a trusted test deployment. HTTP does not encrypt login credentials, session tokens, or documents. A connection profile holds only the server address and display name, and cannot waive the HTTP confirmation.

## Compatibility and development

The independently implemented client uses the [SimpleSync server protocol](https://github.com/jirkacepelka/SimpleSync). The server and its management features are distributed separately under their own terms. The additional grant and workbench views require a server that exposes those endpoints.

Use Node.js 24 or newer. Run `npm ci`, `npm run build`, `npm run lint`, and `npm test`. The build emits `main.js`, `manifest.json`, and `styles.css` in `dist/`. Tests use synthetic data and do not require a real server.

## License

[MIT](LICENSE). Copyright (c) 2026 mowangqiang.
