import {
  type AiTicketDraft,
  aiTicketText,
  applyInterpretation,
  basicQuery,
  fitCandidates,
  insightsRequest,
  interpretRequest,
  mockupRequest,
  type SearchQuery,
  type SearchResponse,
  type SearchScope,
  type StructuredRequest,
  ticketDraftRequest,
  type TrackerId,
  unresolvedText,
  webAddress,
} from "@critiqs/core";
import type { LocalRunner } from "./local-ai.tsx";
import { CritiqsRequestError, type CritiqsTransport, type MockupReply, type MockupTransport, type TicketTransport } from "./transport.ts";

// Requests a person starts, answered by their own AI subscription on their
// computer. The backend still decides everything else: it checks access and
// the project's AI usage rule, chooses what the model reads, and checks the
// answer again before saving it. The model's answer is checked here first,
// with the same check the server uses, and nothing else is sent anywhere.

/** A request the person's local AI couldn't answer, or answered with something Critiqs can't use. */
export class LocalAiError extends CritiqsRequestError {
  constructor(message: string) {
    super("unavailable", message);
  }
}

/** Asks the local CLI, and checks its answer as the server would. */
async function ask<T>({ bridge, provider, model }: LocalRunner, request: StructuredRequest<T>): Promise<T> {
  let response: Awaited<ReturnType<LocalRunner["bridge"]["generateStructured"]>>;
  try {
    response = await bridge.generateStructured({
      task: request.task,
      system: request.system,
      prompt: request.prompt,
      schema: request.schema,
      maxOutputTokens: request.maxOutputTokens,
      provider: provider.id,
      model,
    });
  } catch (error) {
    throw new LocalAiError(`${provider.label} couldn't answer. ${error instanceof Error && error.message !== "" ? error.message : "Check that it is still installed and signed in."}`);
  }
  if (!response.ok) throw new LocalAiError(`${provider.label} couldn't answer. ${response.message}`);
  const parsed = request.parse(response.output);
  if (parsed === null) throw new LocalAiError(`${provider.label}'s answer didn't fit what Critiqs asked for. Try again.`);
  return parsed;
}

const reason = (error: unknown) => (error instanceof Error && error.message !== "" ? error.message : "Something went wrong.");

type LocalSearchSteps = Required<Pick<CritiqsTransport, "prepareLocalSearch" | "retrieveLocalSearch" | "finalizeLocalSearch">>;

/**
 * A search interpreted and summed up by the person's local AI, as the server's
 * search does with its own: the question becomes filters, the backend finds
 * the threads, and the model cites them. Where the project doesn't allow
 * Local AI, or the model fails, it is a basic search on the question's own
 * words and #tags, and says why.
 */
export async function runLocalSearch({
  transport,
  projectId,
  question,
  scope,
  ...runner
}: LocalRunner & { transport: LocalSearchSteps; projectId: string; question: string; scope: SearchScope }): Promise<SearchResponse> {
  const plan = await transport.prepareLocalSearch({ projectId, question, scope });
  const basic = basicQuery(plan.question, plan.scope);
  let notice: string | null = plan.allowed ? null : (plan.disabledReason ?? "This project doesn't allow Local AI.");
  let usable = plan.allowed;
  let query: SearchQuery = basic;
  let mode: SearchResponse["mode"] = "basic";
  if (usable) {
    try {
      const answer = await ask(runner, interpretRequest({ question: plan.question, tags: plan.tags, groups: plan.groups, today: plan.today }));
      query = applyInterpretation(answer, basic, plan.scope);
      mode = "ai";
    } catch (error) {
      notice = reason(error);
      usable = false;
    }
  }
  const retrieved = await transport.retrieveLocalSearch({ projectId, query, groups: plan.groups });
  let insights: SearchResponse["insights"] = [];
  let insightNotice: string | null = null;
  if (usable && retrieved.results.length > 0) {
    try {
      insights = (await ask(runner, insightsRequest(plan.question, fitCandidates(retrieved.candidates)))).findings;
      if (insights.length === 0) insightNotice = "The model found no finding it could support with these threads.";
    } catch (error) {
      insightNotice = `No insights: ${reason(error)}`;
    }
  }
  return await transport.finalizeLocalSearch({
    projectId,
    response: {
      mode,
      notice: notice === null ? null : `AI unavailable: basic search. ${notice}`,
      query: retrieved.query,
      results: retrieved.results,
      truncated: retrieved.truncated,
      insights,
      insightNotice,
    },
  });
}

/**
 * One request of a mockup turn answered by the person's local AI: the
 * backend says what the model reads and which version it builds on, and
 * saves the checked answer unless someone saved another version meanwhile.
 * Takes `mockupReply`'s arguments, so `runAiTurn` runs either.
 */
export async function runLocalMockupReply({
  mockups,
  threadId,
  snapshots,
  continuation,
  ...runner
}: LocalRunner & { mockups: Required<Pick<MockupTransport, "prepareLocalAi" | "finishLocalAi">> } & Pick<Parameters<MockupTransport["mockupReply"]>[0], "threadId" | "snapshots" | "continuation">): Promise<MockupReply> {
  const plan = await mockups.prepareLocalAi({ threadId, snapshots, continuation });
  const answer = await ask(runner, mockupRequest(plan.input));
  return await mockups.finishLocalAi({ threadId, head: plan.head, answer, partial: snapshots.some((entry) => !entry.complete) });
}

/**
 * A ticket drafted by the person's local AI from the thread, in the chosen
 * template's sections, with the thread's link added by Critiqs. Where the
 * project doesn't allow Local AI, or the model fails, it is the draft filled
 * without AI, saying why.
 */
export async function runLocalTicketDraft({
  tickets,
  threadId,
  tracker,
  destinationId,
  templateId,
  ...runner
}: LocalRunner & {
  tickets: Required<Pick<TicketTransport, "prepareLocalDraft">>;
  threadId: string;
  tracker: TrackerId;
  destinationId: string | null;
  templateId: string | null;
}): Promise<AiTicketDraft> {
  const plan = await tickets.prepareLocalDraft({ threadId, tracker, destinationId, templateId });
  const plain = (why: string): AiTicketDraft => ({ ...plan.plain, drafted: "plain", notice: `${why} The draft is filled from the thread without AI.` });
  if (!plan.allowed) return plain(plan.disabledReason ?? "This project doesn't allow Local AI.");
  try {
    const output = await ask(runner, ticketDraftRequest({ thread: plan.source, template: plan.template, outline: plan.outline }));
    // The model writes plain text; the headings, its Markdown, and the thread's link are Critiqs's.
    return { title: unresolvedText(output.title), body: aiTicketText(output.sections, plan.outline, plan.link === null ? null : webAddress(plan.link)), drafted: "ai", notice: null };
  } catch (error) {
    return plain(reason(error));
  }
}
