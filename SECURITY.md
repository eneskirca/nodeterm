# Security Policy

## Reporting a vulnerability

Please do **not** report a security vulnerability in a public issue, pull request or discussion.

Report it privately through GitHub's private vulnerability reporting:

- open <https://github.com/eneskirca/nodeterm/security/advisories/new>, or
- go to this repository's **Security** tab and choose **Report a vulnerability**.

The report is visible only to you and the maintainers. The conversation, a fix and, if one is
warranted, a published advisory all happen on that private thread.

## What to include

- The nodeterm version and the surface: desktop (macOS, Linux or Windows), Server Edition, or the
  mobile companion.
- What an attacker can do, and what they need in order to do it (local account on the same
  machine, access to the network, a crafted project file, a malicious repository, and so on).
- Steps to reproduce, or a proof of concept.
- A suggested fix, if you have one.

## Scope

This policy covers everything shipped as nodeterm: the desktop app and the Server Edition in this
repository, the scripts they install on a machine or an SSH host, the mobile companion apps and the
nodeterm.dev services. The mobile apps and the services live in other repositories; report a
vulnerability in them here as well and it will be routed.

## Supported versions

Security fixes are made on the latest release. Please check that the problem still reproduces on
the latest release before reporting it.
