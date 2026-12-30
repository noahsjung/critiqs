---
title: Organizations and roles
description: Manage Critiqs organizations, invite teammates by email, and see what admins, members, and reviewers can do.
section: Teams and plans
order: 1
requires: [55, 56]
---

An organization owns Critiqs projects and holds their [Critiqs Cloud plan](/docs/plans-and-limits), shared usage limits, and billing.

> **Note:** New projects default to **Your organization only**, so invite reviewers to your organization as members; they join the next time they sign in with that email address. To let clients or external stakeholders review without an organization invite, a project owner can change **Who can review** to **Anyone signed in with the link** in Project setup (see [Projects](/docs/projects#access-and-what-the-project-id-protects)).

## How organizations work

When you set up your first Critiqs project, Critiqs creates a home organization for you (named `<Your name>'s organization`) and makes you its admin.

- **Multiple organizations:** You can belong to more than one organization. When creating a new project in Project setup, choose which organization owns it (it defaults to your home organization).
- **Home organization and personal AI:** When a project's AI usage rule is set to **Each person pays** (or when you save your own Critiqs AI choice in [Your AI](/docs/your-ai)), your Critiqs AI credits (planned, not available yet) count against your home organization's plan while you belong to it. If you do not belong to an eligible home organization, Critiqs falls back to your own usage account on the default plan.
- **Self-hosted deployments:** Team-owned Convex deployments also use organizations and roles to manage who owns projects, while plans and billing stay off.

## Roles and permissions

Every person in an organization is either an **Admin** or a **Member**. A project's **owners** are all admins of its organization plus the member who created that project (while they remain in the organization).

| Action | Admin | Member | Reviewer (outside org) |
| --- | --- | --- | --- |
| Comment, reply, react, mention, resolve threads, export, use Mockup mode | Yes | Yes | Only when the project is set to **Anyone signed in with the link** |
| Delete a thread | Their own, and any in the organization's projects | Their own, and any in projects they created | Their own, when the project is set to **Anyone signed in with the link** |
| Change a project's **Who can review** | Yes | Projects they created | No |
| Create projects in the organization | Yes | Yes | No |
| Manage projects they created (review address, tags and groups, AI settings, plan usage) | Yes | Yes | No |
| Manage every project in the organization | Yes | No | No |
| View organization name, plan, and member names and roles | Yes | Yes | No |
| View members' email addresses and pending invites | Yes | No | No |
| Rename organization, invite people, withdraw invites, change roles, remove members | Yes | No | No |
| Manage plan, billing, overage cap, and extra storage | Yes | No | No |
| Receive alert emails when AI credits run out or hit the overage cap | Yes | No | No |
| Leave the organization | Yes (if another admin remains) | Yes | N/A |

## Open your organization settings

1. Click your avatar in the Critiqs toolbar.
2. Select **Organization…**.
3. If you belong to more than one organization, choose one from the **Organizations** list. The current project's organization appears first.

## Rename an organization

Only admins can rename an organization.

1. Open **Organization…** from your avatar menu.
2. Click **Name**.
3. Enter the new name (up to 80 characters) and click **Save name**.

## Invite teammates

Only admins can invite people to an organization.

1. Open **Organization…** from your avatar menu.
2. Under **Members**, click **Invite by email**.
3. Enter the person's email address.
4. Choose **Member** or **Admin** under **Role**.
5. Click **Send invite**.

When email is configured, Critiqs sends an invitation email (including a link to the current project's review address when it is not a local or private URL). The person joins the organization automatically the next time they sign in to Critiqs with that email address.

> **Note:** Pending invites appear under **Invited** for admins. Click **Withdraw** beside an email address to cancel an invite before it is accepted. An organization can send up to 50 invites per UTC day, and a single inbox can receive up to 5 invite emails per UTC day across organizations.

## Resend a project invitation

An unused invitation to a project expires after seven days. If someone was also invited to the organization, they can still join it after the project invitation expires.

As an organization admin, open **Organization…** and find **Invited to projects**, or open **Who has access** in the project. Click **Resend** next to the address, even if the invitation has expired. The person has seven more days to sign in with that address. The same email limits apply to resends.

## Change a member's role or remove a member

Only admins can change roles or remove other members.

1. Open **Organization…** from your avatar menu.
2. Click the member's row under **Members**.
3. To change their role, pick **Admin** or **Member** in **Role**. The change saves immediately.
4. To remove them, click **Remove from organization** and confirm.

Rules to keep in mind:

- **At least one admin:** You cannot demote or remove the last admin of an organization. Make another member an admin first.
- **Projects stay with the organization:** If a member leaves or is removed, any projects they created remain in the organization and its admins continue managing them.
- **Leaving an organization:** Members (and admins when another admin remains) can open **Organization…** and choose **Leave organization**. If you leave your home organization, your personal Critiqs AI usage falls back to your own usage account on the default plan until Critiqs creates a new home organization for you the next time you create a project.
