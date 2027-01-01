# Release Guide

## Before publishing

All package publishers, including manual and nightly jobs, require the reusable [release readiness workflow](.github/workflows/release_readiness.yml) to succeed on the same commit on `main`. Run it independently with **Run workflow** to check a candidate without publishing. It runs unit tests and exercises the core wheel and tarball without a wallet, payment or external provider call. No publishing credentials are passed to those jobs.

For each package, compare the candidate with the commit behind its last published version, including shared dependencies and release tooling. Review provider defaults, external data sharing, spending consent, lockfile changes and compatibility. Require maintainer sign-off on the exact revision before distribution. If evidence is missing, hold the release. Follow the [private reporting policy](SECURITY.md) for sensitive findings.

This is a source-revision gate, not artifact promotion: the existing publishers still build their own artifacts. The example checks cover the two core SDKs, not every integration. Configure required reviewers on the `npm` and `pypi` environments before relying on manual sign-off as an enforced control.

## TypeScript

When ready to release the TypeScript packages, just review & merge the changesets PR (look for a PR titled "chore: version typescript packages"). This will automatically kick off the publish in the [changesets action](https://github.com/coinbase/agentkit/tree/main/.github/workflows/version_publish_npm.yml).

## Python

When ready to release the Python packages, follow these steps.

1. From the `python/` folder, run: `./scripts/version_phase_1.sh --prod`. This will automatically open a PR.
2. Get the PR reviewed and merge to `main`
3. Run the GitHub Action to release changed package
   - [Publish AgentKit Core Action](https://github.com/coinbase/agentkit/actions/workflows/publish_pypi_coinbase_agentkit.yml)
4. From the `python/` folder, run: `./scripts/version_phase_2.sh --prod`. This will automatically open a PR.
5. Get the PR reviewed and merge to `main`
4. Run GitHub Actions to release changed packages
   - [Publish Create Onchain Agent Action](https://github.com/coinbase/agentkit/actions/workflows/publish_pypi_create_onchain_agent.yml)
   - [Publish Agentkit Langchain Action](https://github.com/coinbase/agentkit/actions/workflows/publish_pypi_coinbase_agentkit_langchain.yml)
   - [Publish Open AI Extension](https://github.com/coinbase/agentkit/actions/workflows/publish_pypi_coinbase_agentkit_openai_agents_sdk.yml)
