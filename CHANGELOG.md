# Changelog

## 0.5.13 — 2026-12-09

- 合并独立「正式资料」目录、首次连接恢复、记住账号与密码、直接输入服务器地址及旧配置回填。保留中文目录、嵌套文件、目录标记和文件指纹核验。
- 根目录模式首次连接时检查目录及文件。桌面端检查未被 Obsidian 索引的隐藏内容。原版随包引导文件仍按内容核对。
- 接收目录和应用索引时校验相对路径，覆盖 Windows 保留名、短名别名、控制字符和同名冲突。桌面写入前检查重定向、目录链接和文件硬链接，保护自定义配置目录与本地留存副本。
- 请求超过 60 秒给出中文提示并允许重试。错误提示不回显原始网络异常、响应正文或请求凭据。
- “记住密码”开关即时更新自动填充内容。版本清单、依赖锁文件和最低应用版本在构建时交叉核验。

## 0.5.12

- Make the server address field the standard sign-in entry and remove the configuration file import control.
- Prefill previously saved server addresses, including addresses supplied by earlier local connection profiles.

## 0.5.11

- Add independent, opt-in sign-in choices to remember the account and remember the password in Obsidian SecretStorage.
- Recover from an unfinished first connection when the old synchronization destination is still empty, and identify the original account when a vault binding remains in use.

## 0.5.10

- Allow first-time sync into an empty or new 正式资料 folder inside an unbound vault that already contains notes.
- Identify a conflicting destination and keep the empty-vault requirement for root-layout synchronization.

## 0.5.9

- Add visible dropdown arrows to the synchronization settings, directory layout, and department selectors. Keyboard and mobile selection continue to use native controls.
- Keep the server address out of the sign-in form when an administrator-provided profile or saved vault connection already selects it. Manual connections still accept a server address, and HTTP still requires explicit confirmation.
- Show the web workbench link as soon as an administrator-provided connection profile is imported. Existing sessions and vault bindings continue to determine the destination when present.

## 0.5.8 — 2026-12-01

- Use Obsidian settings headings and adjust hidden-control styles.
- Published to the Obsidian Community directory after automated review.

## 0.5.7 — 2026-12-01

- Prepare the first submission candidate under the MIT license.
- Import administrator-provided server profiles and migrate saved sessions to Obsidian SecretStorage.
- Protect custom Obsidian configuration directories during synchronization.
