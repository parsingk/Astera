"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";
import { AgentBadge, ProviderBadge } from "../ProviderBadge";
import { agentBadgeKindOf } from "../../lib/agentStatusBar";
import type { Provider } from "../../../../core/providers/meta";

/** How far from the end still counts as at the end, the gap above the composer included. */
const NEAR_END = 32;

/** Where the thread scrolls to as a card `height` tall takes its room above the composer: its end, for a person who was
 *  at the end before the card; null leaves it. */
export function scrollTopForCard(v: { scrollTop: number; scrollHeight: number; clientHeight: number }, height: number): number | null {
  const end = v.scrollHeight - v.clientHeight;
  return end > v.scrollTop && end - v.scrollTop <= height + NEAR_END ? end : null;
}

/** The top line of a card above the composer (`.req-card` in styles.css): a dot that says what kind of notice it is, the
 *  one thing it says, and whatever belongs at its right end. The dot is the tab's own "waiting on you" colour unless
 *  `dot` says the session is over.
 *
 *  It also keeps the conversation's end in view as the card appears: the thread does not follow its own end
 *  (turnAnchor="top"), so the card would cover the last thing the agent said, which is what the person answers by. */
export function RequestCardHead({ title, dot, children }: { title: string; dot?: "ended" | "failed"; children?: ReactNode }): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const card = ref.current?.closest(".req-card");
    const thread = card?.closest('[data-slot="aui_thread-viewport"]');
    if (!card || !thread) return;
    const top = scrollTopForCard(thread, card.getBoundingClientRect().height);
    if (top !== null) thread.scrollTo({ top, behavior: "instant" });
  }, []);
  return (
    <div ref={ref} className="req-card-head">
      <span aria-hidden="true" className={dot ? `req-card-dot ${dot}` : "req-card-dot"} />
      <p className="req-card-title">{title}</p>
      {children}
    </div>
  );
}

/** Who asks, small at the head's right end: the logo its tab and account have, and its name. `agentId` is an ACP
 *  session's agent by its catalog id; an agent not yet known by it has its name alone. */
export function RequestAsker({ name, provider, agent, agentId }: { name: string; provider: Provider; agent: boolean; agentId?: string | undefined }): ReactNode {
  const kind = agentBadgeKindOf(agentId);
  return (
    <span className="req-card-who">
      {agent ? kind && <AgentBadge kind={kind} agentId={agentId} /> : <ProviderBadge provider={provider} />}
      <span>{name}</span>
    </span>
  );
}
