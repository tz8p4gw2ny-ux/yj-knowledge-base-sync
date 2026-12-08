# Changelog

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
