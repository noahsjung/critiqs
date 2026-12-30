import { MailError, resendMailer } from "@critiqs/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { emailConfigured } from "./lib/email";

/**
 * Emails a new invite once. A deployment without email, or a failed send,
 * leaves the invite waiting: the person still joins when they sign in with
 * the invited address.
 */
export const sendInvite = internalAction({
  args: { inviteId: v.id("invites"), projectId: v.union(v.string(), v.null()) },
  handler: async (ctx, args) => {
    if (!emailConfigured()) return;
    const apiKey = process.env.RESEND_API_KEY!;
    const from = process.env.CRITIQS_EMAIL_FROM!;
    const message = await ctx.runMutation(internal.organizations.claimInviteEmail, args);
    if (message === null) return;
    try {
      await resendMailer({ apiKey, from }).send(message);
    } catch (error) {
      if (!(error instanceof MailError)) throw error;
      console.error("Critiqs couldn't send an invite email:", error.message);
    }
  },
});

/**
 * Emails a new project-level invite once. A deployment without email, or a
 * failed send, leaves the invite waiting: the person still gets access when
 * they sign in with the invited address.
 */
export const sendProjectInvite = internalAction({
  args: {
    inviteId: v.id("projectInvites"),
    generation: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!emailConfigured()) return;
    const apiKey = process.env.RESEND_API_KEY!;
    const from = process.env.CRITIQS_EMAIL_FROM!;
    const message = await ctx.runMutation(internal.projects.claimProjectInviteEmail, {
      inviteId: args.inviteId,
      generation: args.generation ?? 0,
    });
    if (message === null) return;
    try {
      await resendMailer({ apiKey, from }).send(message);
    } catch (error) {
      if (!(error instanceof MailError)) throw error;
      console.error("Critiqs couldn't send a project invite email:", error.message);
    }
  },
});

/**
 * Emails an organization's admins when one of its projects is soft-deleted.
 * A deployment without email, or a failed send to one admin, leaves the
 * deletion itself intact and still emails the remaining admins.
 */
export const sendProjectDeleted = internalAction({
  args: { projectId: v.id("projects"), deletedAt: v.number() },
  handler: async (ctx, args) => {
    if (!emailConfigured()) return;
    const apiKey = process.env.RESEND_API_KEY!;
    const from = process.env.CRITIQS_EMAIL_FROM!;
    const messages = await ctx.runQuery(internal.projects.deletionEmails, args);
    if (messages.length === 0) return;
    const mailer = resendMailer({ apiKey, from });
    for (const message of messages) {
      try {
        await mailer.send(message);
      } catch (error) {
        if (!(error instanceof MailError)) throw error;
        console.error("Critiqs couldn't send a project deletion email:", error.message);
      }
    }
  },
});
