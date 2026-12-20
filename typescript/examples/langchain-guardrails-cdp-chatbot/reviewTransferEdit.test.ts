import assert from "node:assert/strict";
import { test } from "node:test";
import { AIMessageChunk } from "@langchain/core/messages";
import { tool } from "@langchain/core/tools";
import { FakeStreamingChatModel } from "@langchain/core/utils/testing";
import { Command, MemorySaver } from "@langchain/langgraph";
import { createAgent, humanInTheLoopMiddleware, type HITLRequest } from "langchain";
import { z } from "zod";
import { reviewTransferEdit } from "./reviewTransferEdit";

const name = "ERC20ActionProvider_transfer";
const args = {
  amount: "1.5",
  tokenAddress: "0x0000000000000000000000000000000000000001",
  destinationAddress: "0x0000000000000000000000000000000000000002",
};
const recipient = "0x0000000000000000000000000000000000000003";

for (const [destination, answer] of [
  [recipient, "no"],
  [recipient, ""],
  ["", "yes"],
  [recipient, "y"],
]) {
  test(`edit with ${destination ? "changed" : "unchanged"} recipient, answer ${answer || "Enter"}`, async t => {
    const wallet = {
      getAddress: () => "0x0000000000000000000000000000000000000004",
      getNetwork: () => ({ protocolFamily: "evm", networkId: "base-sepolia" }),
      send: t.mock.fn(async (_: typeof args) => "sent"),
    };
    const chunks = [
      new AIMessageChunk({ content: "", tool_calls: [{ name, args, id: "transfer" }] }),
    ];
    const agent = createAgent({
      model: new FakeStreamingChatModel({ chunks }),
      tools: [
        tool(wallet.send, {
          name,
          description: "Transfer tokens",
          schema: z.object({
            amount: z.string(),
            tokenAddress: z.string(),
            destinationAddress: z.string(),
          }),
        }),
      ],
      checkpointer: new MemorySaver(),
      middleware: [humanInTheLoopMiddleware({ interruptOn: { [name]: true } })],
    });
    const config = { configurable: { thread_id: "test" } };
    const result = await agent.invoke(
      { messages: [{ role: "user", content: "Send 1.5 tokens" }] },
      config,
    );
    const request = (result.__interrupt__![0].value as HITLRequest).actionRequests[0];
    // The next model turn should finish without proposing another transfer.
    chunks.length = 0;
    const replies = ["", "", destination, answer];
    const decision = await reviewTransferEdit(request, wallet, async prompt => {
      const reply = replies.shift();
      assert.ok(reply !== undefined);
      if (!replies.length) {
        assert.match(prompt, /Network: base-sepolia/);
        assert.ok(prompt.includes(wallet.getAddress()));
        assert.ok(prompt.includes(`Original: ${JSON.stringify(args, null, 2)}`));
        const final = { ...args, destinationAddress: destination || args.destinationAddress };
        assert.ok(prompt.includes(`Final: ${JSON.stringify(final, null, 2)}`));
        assert.ok(
          prompt.includes(`Changed fields: ${destination ? "destinationAddress" : "none"}`),
        );
      }
      console.log(prompt + reply);
      return reply;
    });
    assert.equal(replies.length, 0);
    assert.equal(wallet.send.mock.callCount(), 0);
    await agent.invoke(new Command({ resume: { decisions: [decision] } }), config);
    if (answer === "no" || answer === "") {
      assert.equal(decision.type, "reject");
      assert.equal(wallet.send.mock.callCount(), 0);
    } else {
      assert.equal(wallet.send.mock.callCount(), 1);
      assert.deepEqual(wallet.send.mock.calls[0].arguments[0], {
        ...args,
        destinationAddress: destination || args.destinationAddress,
      });
    }
  });
}
