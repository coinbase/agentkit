import type { WalletProvider } from "@coinbase/agentkit";
import type { ActionRequest, EditDecision, RejectDecision } from "langchain";

/**
 * Ask for a final decision on the exact ERC-20 arguments to resume with.
 *
 * @param request - Interrupted transfer
 * @param wallet - Active wallet providing the network and sender
 * @param question - Interactive prompt
 * @returns An edit only on explicit confirmation, otherwise a rejection
 */
export async function reviewTransferEdit(
  request: ActionRequest,
  wallet: Pick<WalletProvider, "getNetwork" | "getAddress">,
  question: (prompt: string) => Promise<string>,
): Promise<EditDecision | RejectDecision> {
  const args = { ...request.args };
  const changed: string[] = [];
  console.log("\nEdit arguments (press Enter to keep current value):");
  for (const [key, original] of Object.entries(request.args)) {
    const input = await question(`  ${key} [${JSON.stringify(original)}]: `);
    if (input.trim() === "") continue;
    // ERC-20 amounts and addresses are strings.
    args[key] = input;
    if (input !== original) changed.push(key);
  }

  const network = wallet.getNetwork();
  const summary = [
    `Network: ${network.networkId ?? network.chainId ?? "unknown"}`,
    `From: ${wallet.getAddress()}`,
    `Original: ${JSON.stringify(request.args, null, 2)}`,
    `Final: ${JSON.stringify(args, null, 2)}`,
    `Changed fields: ${changed.join(", ") || "none"}`,
    "Confirm this ERC-20 transfer? (yes/no): ",
  ].join("\n");
  const answer = (await question(summary)).trim().toLowerCase();
  if (answer !== "yes" && answer !== "y") {
    return { type: "reject", message: "User declined the edited transfer." };
  }
  return { type: "edit", editedAction: { name: request.name, args } };
}
