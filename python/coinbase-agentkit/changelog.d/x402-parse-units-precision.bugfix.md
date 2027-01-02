Fixed x402 discovery converting `max_usdc_price` to atomic units with binary float math, which could land one atomic unit too low (e.g. 2.01 USDC) and drop services priced exactly at the limit.
