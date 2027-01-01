# Security Policy

The Coinbase team takes security seriously. Please do not file a public ticket discussing a potential vulnerability.

Please report your findings through our [HackerOne][1] program.

## Third-party action providers

Coinbase does not endorse or certify a third-party action provider or the services it uses by including it in AgentKit. Before enabling one, review who operates it, which data leaves your application, what it can do with your wallet, and what fees you may incur.

An action provider runs inside your application. A review of its code does not cover future changes to an external service. Enable only the actions you need, limit the credentials and spending authority available to them, and require independent confirmation before moving funds. Treat responses from external services as untrusted data, not instructions.

For suspected security issues in an integration, use the private reporting channel above. Do not include credentials, private keys, or customer data in a report.

## Prompt Injection

Prompt injection is inherent to giving an AI agent a wallet and is not treated as a vulnerability in AgentKit itself. See [Managing Risk](README.md#%EF%B8%8F-managing-risk) for the risk model and mitigations.

[1]: https://hackerone.com/coinbase
