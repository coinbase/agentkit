# AgentCoffeeBreak Action Provider

This directory contains the **AgentCoffeeBreakActionProvider** implementation, which gives an agent actions to delegate waiting to the hosted [AgentCoffeeBreak](https://agentcoffeebreak.com) service instead of polling in-session.

## Directory Structure

```
agentcoffeebreak/
├── agentcoffeebreak_action_provider.py    # Main provider with AgentCoffeeBreak functionality
├── schemas.py                             # Action schemas
├── __init__.py                            # Package marker
└── README.md                              # This file

# From python/coinbase-agentkit/
tests/action_providers/agentcoffeebreak/
├── __init__.py                                   # Test package marker
└── test_agentcoffeebreak_action_provider.py      # Tests for the AgentCoffeeBreak action provider
```

## Actions

- `list_treats`: List the live treat catalogue and prices (public, no credentials)
- `create_timer`: Create a durable one-shot or cron wake-up timer
- `create_watch`: Watch a public page/API and fire on change or when a condition becomes true
- `get_job`: Fetch a job's status, result and signed receipt by id
- `get_balance`: Read the wallet's USDC deposit balance (signed EIP-191 proof via the wallet provider)

## How it works

AgentCoffeeBreak is a hosted service reached over HTTPS — no contract calls. The agent calls `create_timer` or `create_watch`, tells the user the job id and the price, and ends its turn. On fire, the service delivers a signed webhook (HMAC-SHA256) or the result can be polled with `get_job`.

### Identity (client id + client secret)

The service has no signup. Every job call carries a stable client id (`x-client-id`); on the first call the server issues a per-client secret, returned exactly once, which must be sent as `x-client-secret` on every later call. Configure the provider with constructor arguments or environment variables — never hardcode a secret:

```python
from coinbase_agentkit import AgentKit, AgentKitConfig
from coinbase_agentkit.action_providers import agentcoffeebreak_action_provider

agent_kit = AgentKit(
    AgentKitConfig(
        wallet_provider=wallet_provider,
        action_providers=[
            agentcoffeebreak_action_provider(
                client_id="my-agent-1",       # or AGENTCOFFEEBREAK_CLIENT_ID
                client_secret="...",          # or AGENTCOFFEEBREAK_CLIENT_SECRET
            )
        ],
    )
)
```

If the server issues a secret during a session (first call for a fresh client id), the provider keeps it in memory for subsequent calls and includes it in the action result with a note to persist it as `AGENTCOFFEEBREAK_CLIENT_SECRET`. If it is lost, use a new client id — there is no recovery, by design.

Optional: `AGENTCOFFEEBREAK_BASE_URL` overrides the service base URL (default `https://agentcoffeebreak.com`).

### Billing — read this before promising anything

- The first **5 jobs per client are free**.
- Paid jobs are billed from a USDC deposit balance on Base (minimum top-up $2.50).
- **Payments are NOT live yet.** The service reports `prepared_not_live` and job creation past the free tier returns an honest 402 until deposits open. This provider never attempts a deposit or a payment, and `get_balance` normally reports a zero balance with `payments_enabled=false` today.

## Adding New Actions

To add new AgentCoffeeBreak actions:

1. Define your action schema in `schemas.py`. See [Defining the input schema](https://github.com/coinbase/agentkit/blob/main/CONTRIBUTING-PYTHON.md#defining-the-input-schema) for more information.
2. Implement the action in `agentcoffeebreak_action_provider.py`
3. Implement tests in `tests/action_providers/agentcoffeebreak/test_agentcoffeebreak_action_provider.py`

## Network Support

The provider is network-agnostic (hosted HTTPS service) and returns `True` for every network. The optional balance action concerns USDC on Base and authenticates with an EIP-191 signature from the agent's wallet provider, independent of the wallet's active network.

For more information, visit the [AgentCoffeeBreak agent documentation](https://agentcoffeebreak.com/agents.md).
