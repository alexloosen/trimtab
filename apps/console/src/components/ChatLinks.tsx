import type { ChatChannel, ChatLinkState, User } from '@trimtab/core';
import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { useResource } from '../lib/resource.ts';
import { ErrorNote } from './page.tsx';
import { SecretNotice } from './SecretNotice.tsx';

const names = { slack: 'Slack', teams: 'Microsoft Teams' };

function ChatAccount({ link, onChanged, userId }: {
  link: ChatLinkState; onChanged: () => void; userId?: string;
}) {
  const { channel, enabled, linkedId, pending } = link;
  const name = names[channel];
  const [secret, setSecret] = useState<{ code: string; id: string }>();
  const [busy, setBusy] = useState(false);
  const [remove, setRemove] = useState(false);
  const [error, setError] = useState<Error>();
  const expires = pending?.expiresAt;
  useEffect(() => {
    if (!expires) return;
    const timeout = setTimeout(() => {
      setSecret(undefined);
      onChanged();
    }, Math.max(0, Date.parse(expires) - Date.now()));
    return () => clearTimeout(timeout);
  }, [expires, onChanged]);

  async function change(operation: 'request' | 'confirm' | 'remove') {
    setBusy(true);
    setError(undefined);
    setSecret(undefined);
    try {
      if (operation === 'request') setSecret(await api.startChatLink(channel));
      else if (operation === 'confirm' && pending) await api.confirmChatLink(channel, pending.id);
      else if (operation === 'remove') await api.removeChatLink(channel, userId);
      setRemove(false);
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause : new Error('Check the current account and try again.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card card-pad stack-sm" aria-label={name}>
      <h3>{name}</h3>
      {linkedId ? <>
        <p>Verified account · <code style={{ overflowWrap: 'anywhere' }}>{linkedId}</code></p>
        {remove ? <>
          <p>Remove this link? Decisions from this chat account will stop immediately.</p>
          <div className="row">
            <button type="button" className="button small danger" disabled={busy} onClick={() => change('remove')}>Confirm removal</button>
            <button type="button" className="button small" onClick={() => setRemove(false)}>Keep link</button>
          </div>
        </> : <div><button type="button" className="button small" onClick={() => setRemove(true)}>Remove link</button></div>}
      </> : enabled && pending ? <>
        {pending.externalUserId ? <>
          <p>Signed reply from <code style={{ overflowWrap: 'anywhere' }}>{pending.externalUserId}</code>.
            Only confirm if this is your own {name} account.</p>
          <div><button type="button" className="button primary small" disabled={busy} onClick={() => change('confirm')}>Confirm {name} account</button></div>
        </> : <>
          {secret?.id === pending.id && <SecretNotice title={name + ' verification command'}
            secret={(channel === 'slack' ? '/trimtab-link ' : 'trimtab-link ') + secret.code}
            hint={channel === 'slack' ? 'Run this once in your private Slack app conversation. Never share the code.'
              : 'Send this once in a private message to your Teams relay. Never share the code.'}
            onDone={() => setSecret(undefined)} />}
          <p>Waiting for a signed reply. The code expires at {new Date(pending.expiresAt).toLocaleTimeString()}.</p>
          <div className="row">
            <button type="button" className="button small primary" disabled={busy} onClick={onChanged}>Check for reply</button>
            <button type="button" className="button small" disabled={busy} onClick={() => change('request')}>Replace code</button>
          </div>
        </>}
        <div><button type="button" className="button small ghost" disabled={busy} onClick={() => change('remove')}>Cancel linking</button></div>
      </> : enabled && <div>
        <button type="button" className="button small" disabled={busy} onClick={() => change('request')}>Link {name}</button>
      </div>}
      {error && <ErrorNote error={error} />}
    </section>
  );
}

export function ChatLinks() {
  const links = useResource('chat-links', api.chatLinks);
  const visible = links.data?.filter(item => item.enabled || item.linkedId) ?? [];
  if (links.error) return <ErrorNote error={links.error} />;
  return (
    <section className="section">
      <h2>Chat approvals</h2>
      {visible.length > 0 ? <>
        <p>{visible.some(item => item.enabled)
          ? 'Verify your own chat account to use interactive approvals. Your Trimtab role still determines what you can decide.'
          : 'Chat approvals are off. You can remove existing links here. Review actions in the console.'}</p>
        <div className="card-grid">
          {visible.map(item => <ChatAccount key={item.channel} link={item} onChanged={links.reload} />)}
        </div>
      </> : <p>{links.loading ? 'Checking chat availability…' : 'Chat linking is off. Review decisions in the console.'}</p>}
    </section>
  );
}

/** Administrators may revoke a link. Establishing one always requires the owner's session. */
export function AdminChatLinks({ user, onChanged }: { user: User; onChanged: () => void }) {
  const channels: ChatChannel[] = ['slack', 'teams'];
  return channels.map(channel => {
    const linkedId = channel === 'slack' ? user.slackUserId : user.teamsUserId;
    return linkedId && <ChatAccount key={channel} userId={user.id} link={{ linkedId, channel, enabled: false }} onChanged={onChanged} />;
  });
}
