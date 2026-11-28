# Security Policy

## Supported versions

Only the latest release of Proscenium receives fixes.

## Reporting a vulnerability

Please **do not open a public issue** for a security problem. Report it privately through [GitHub Security Advisories](https://github.com/DMBerlin/foundryvtt-module--proscenium/security/advisories/new).

Include the Foundry VTT build, the game system, the Proscenium version, and steps to reproduce. You should get an acknowledgement within 7 days. Once a fix is released, the advisory will be published with credit to you, unless you prefer to remain anonymous.

## Scope

Proscenium runs entirely in the Foundry VTT client and only writes to Scene and Token documents through Foundry's permission model. Relevant reports include unescaped user-controlled content in Proscenium's UI, or a way for players to change documents they do not own.
