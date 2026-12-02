import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Session } from '@supabase/supabase-js';
import {
  authClient, currentSession, ensureGuest, getAdmin, getBoard, getProfile, googleSignInAvailable, moderate, onlineEnabled, setUsername,
  type AdminReport, type Board, type Period, type PlayerProfile,
} from '../online/client';
import { captchaToken } from '../online/captcha';
import { formatBowlNumber } from '../game/daily';

const periods: [Period, string][] = [['daily', 'Daily'], ['weekly', 'Weekly'], ['all', 'All time'], ['skill', 'Skill']];
const message = (error: unknown) => error instanceof Error ? error.message : 'Online play is temporarily unavailable.';
const format = (value: number) => value.toLocaleString();
const displayName = (name: string) => name.startsWith('guest_') ? `Guest ${name.slice(-7).toUpperCase()}` : name;

export default function OnlineDialog({ screen, bowl, onClose }: { screen: 'leaderboard' | 'account'; bowl: number; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => { dialog?.close(); };
  }, []);
  return (
    <dialog ref={ref} className="panel online-dialog" aria-labelledby="online-title" onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <header className="online-head">
        <h2 id="online-title">{screen === 'leaderboard' ? 'Global leaderboard' : 'Player account'}</h2>
        <button type="button" className="btn" onClick={onClose}>Close</button>
      </header>
      {!onlineEnabled ? <p>Online play is unavailable. You can still play on this device.</p>
        : screen === 'leaderboard' ? <Leaderboard bowl={bowl} /> : <Account />}
    </dialog>
  );
}

function Leaderboard({ bowl }: { bowl: number }) {
  const [period, setPeriod] = useState<Period>('daily');
  const [page, setPage] = useState(0);
  const [board, setBoard] = useState<Board | null>(null);
  const [failure, setFailure] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setBoard(null);
    setFailure('');
    getBoard(period, page).then((value) => { if (active) setBoard(value); })
      .catch((error) => { if (active) setFailure(message(error)); });
    return () => { active = false; };
  }, [period, page, retry]);

  return <>
    <div className="online-actions" aria-label="Leaderboard period">
      {periods.map(([id, label]) => <button key={id} className="btn" aria-pressed={period === id}
        onClick={() => { setPeriod(id); setPage(0); }}>{label}</button>)}
    </div>
    {period === 'daily' && <h3 className="board-bowl">Daily Bowl {formatBowlNumber(bowl)}</h3>}
    {failure ? <div role="status"><p>{failure}</p><button className="btn" onClick={() => setRetry(retry + 1)}>Try again</button></div>
      : !board ? <p role="status">Loading scores…</p>
      : board.rows.length === 0 ? <p>No verified results for this period yet.</p>
      : <table>
        <thead><tr><th scope="col">Place</th><th scope="col">Player</th><th scope="col">{period === 'skill' ? 'Rating' : 'Score'}</th></tr></thead>
        <tbody>{board.rows.map((row) => <tr key={row.username}>
          <td>{row.rank}</td><td>{displayName(row.username)}{row.division && <small>{row.division}</small>}</td>
          <td>{format(row.value)}</td>
        </tr>)}</tbody>
      </table>}
    {board && (page > 0 || board.more) && <div className="online-actions">
      <button className="btn" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
      <button className="btn" disabled={!board.more || page === 24} onClick={() => setPage(page + 1)}>Next</button>
    </div>}
    <p><a href="/ranking/">How rankings work</a></p>
  </>;
}

function Account() {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<PlayerProfile | null>(null);
  const [offset, setOffset] = useState(0);
  const [reload, setReload] = useState(0);
  const [email, setEmail] = useState('');
  const [otp, setOtp] = useState('');
  const [pending, setPending] = useState<'email' | 'email_change' | null>(null);
  const [name, setName] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [admin, setAdmin] = useState(false);
  const [existing, setExisting] = useState(false);
  const [googleAvailable, setGoogleAvailable] = useState<boolean | null>(null);

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams(location.search);
    const failed = params.has('error');
    const returning = failed || params.has('code');
    currentSession().then((value) => {
      if (!active) return;
      setSession(value);
      if (returning) {
        setStatus(!failed && value && !value.user.is_anonymous
          ? 'Signed in to Word Soup.'
          : 'Sign-in did not finish. Request a new email or try signing in again in this browser.');
      }
    })
      .catch((error: unknown) => { if (active) setStatus(message(error)); })
      .finally(() => { if (active) setReady(true); });
    googleSignInAvailable().catch(() => false).then((available) => { if (active) setGoogleAvailable(available); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!session) { setProfile(null); return; }
    let active = true;
    getProfile(session, offset).then((value) => {
      if (active) {
        setProfile(value);
        setName(value.username.startsWith('guest_') ? '' : value.username);
      }
    }).catch((error) => { if (active) setStatus(message(error)); });
    return () => { active = false; };
  }, [session, offset, reload]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setStatus('');
    try { await action(); }
    catch (error) { setStatus(message(error)); }
    finally { setBusy(false); }
  }

  const redirectTo = new URL('/', location.origin).href;
  async function emailAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await run(async () => {
      const { auth } = await authClient();
      if (pending) {
        const result = await auth.verifyOtp({ type: pending, email, token: otp.trim() });
        if (result.error) throw result.error;
        const verified = result.data.session ?? await currentSession();
        if (!verified || verified.user.is_anonymous) throw new Error('Sign-in did not finish. Try requesting a new code.');
        setSession(verified);
        setPending(null);
        setOtp('');
        setReload((value) => value + 1);
        setStatus('Email verified. You’re signed in to Word Soup.');
        return;
      }
      const link = !!session?.user.is_anonymous && !existing;
      const result = link
        ? await auth.updateUser({ email }, { emailRedirectTo: redirectTo })
        : await auth.signInWithOtp({ email, options: {
          emailRedirectTo: redirectTo, captchaToken: await captchaToken(), shouldCreateUser: !existing,
        } });
      if (result.error) throw result.error;
      setPending(link ? 'email_change' : 'email');
      setStatus('Enter the code from your email. If the email has a sign-in link, open it in this browser.');
    });
  }

  function google() {
    void run(async () => {
      const { auth } = await authClient();
      const options = { redirectTo };
      const result = session?.user.is_anonymous && !existing
        ? await auth.linkIdentity({ provider: 'google', options })
        : await auth.signInWithOAuth({ provider: 'google', options });
      if (result.error) throw result.error;
    });
  }

  if (admin && profile?.admin && session) return <Admin session={session} close={() => setAdmin(false)} />;
  if (!ready) return <p role="status">Loading account…</p>;
  return <>
    {session && profile && <>
      <h3>{displayName(profile.username)}</h3>
      <dl className="online-metrics">
        <div><dt>Verified bowls</dt><dd>{format(profile.games)}</dd></div>
        <div><dt>Words served</dt><dd>{format(profile.words)}</dd></div>
        <div><dt>Personal best</dt><dd>{format(profile.best)}</dd></div>
        <div><dt>Skill division</dt><dd>{profile.division ? `${profile.division} · ${profile.rating}` : 'Provisional'}</dd></div>
      </dl>
      {profile.rating !== null && profile.rating < 95 && <p>{nextDivision(profile.rating)}</p>}
      <form className="online-form" onSubmit={(event) => {
        event.preventDefault();
        void run(async () => {
          await setUsername(session, name);
          setReload((value) => value + 1);
          setStatus('Username updated.');
        });
      }}>
        <label htmlFor="player-name">Public username</label>
        <input id="player-name" value={name} onChange={(event) => setName(event.target.value)} minLength={3} maxLength={20}
          pattern="[A-Za-z0-9_]{3,20}" autoComplete="nickname" required />
        <button className="btn" disabled={busy}>Save username</button>
      </form>
      {profile.history.length > 0 && <>
        <h3>Match history</h3>
        <table><thead><tr><th scope="col">Bowl date</th><th scope="col">Score</th><th scope="col">Words</th></tr></thead>
          <tbody>{profile.history.slice(0, 20).map((run) => <tr key={run.day}>
            <td>{run.day}</td><td>{format(run.score)}</td><td>{run.summary.wordCount}</td>
          </tr>)}</tbody>
        </table>
        <div className="online-actions">
          {offset > 0 && <button className="btn" onClick={() => setOffset(offset - 20)}>Newer</button>}
          {profile.history.length > 20 && offset < 1000 && <button className="btn" onClick={() => setOffset(offset + 20)}>Older</button>}
        </div>
      </>}
      {profile.admin && <button className="btn" onClick={() => setAdmin(true)}>Administration</button>}
    </>}
    {(!session || session.user.is_anonymous) && <>
      <h3>{existing ? 'Sign in to an existing account' : session ? 'Keep your guest progress' : 'Sign in or create an account'}</h3>
      {session && <p>{existing ? 'This browser will switch to the existing account and show that account’s progress.'
        : 'Connect an unused email address or Google account to keep your existing online progress.'}</p>}
      <button className="btn" disabled={busy || googleAvailable !== true} onClick={google}>{session && !existing ? 'Connect Google' : 'Continue with Google'}</button>
      {googleAvailable === false && <p>Google sign-in is currently unavailable.</p>}
      <form className="online-form" onSubmit={(event) => { void emailAction(event); }}>
        <label htmlFor="account-email">Email address</label>
        <input id="account-email" type="email" autoComplete="email" required readOnly={Boolean(pending)}
          value={email} onChange={(event) => setEmail(event.target.value)} />
        {pending && <><label htmlFor="email-code">Email code</label>
          <input id="email-code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]+" value={otp}
            onChange={(event) => setOtp(event.target.value)} required /></>}
        <button className="btn" disabled={busy}>{pending ? 'Verify code' : 'Send sign-in email'}</button>
        {pending && <button type="button" className="btn" disabled={busy} onClick={() => {
          setPending(null);
          setOtp('');
          setStatus('');
        }}>Change email</button>}
      </form>
      {session && <button className="btn" disabled={busy || Boolean(pending)} onClick={() => setExisting(!existing)}>
        {existing ? 'Keep this guest' : 'Use an existing account'}
      </button>}
      {!session && <button className="btn" disabled={busy} onClick={() => void run(async () => setSession(await ensureGuest()))}>Continue as guest</button>}
    </>}
    {session && !session.user.is_anonymous && <button className="btn" disabled={busy} onClick={() => void run(async () => {
      const { error } = await (await authClient()).auth.signOut({ scope: 'local' });
      if (error) throw error;
      setSession(null);
      setOffset(0);
    })}>Sign out</button>}
    {status && <p role="status">{status}</p>}
  </>;
}

function nextDivision(rating: number): string {
  const tier = ([[40, 'Silver'], [60, 'Gold'], [80, 'Platinum'], [95, 'Diamond']] as const)
    .find(([threshold]) => rating < threshold);
  if (!tier) return '';
  const remaining = Math.ceil((tier[0] - rating) * 100) / 100;
  return `${remaining.toLocaleString()} rating points to ${tier[1]}.`;
}

function Admin({ session, close }: { session: Session; close: () => void }) {
  const [report, setReport] = useState<AdminReport | null>(null);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState('');
  useEffect(() => {
    let active = true;
    getAdmin(session).then((value) => { if (active) setReport(value); })
      .catch((error) => { if (active) setStatus(message(error)); });
    return () => { active = false; };
  }, [session]);
  const action = async (id: string, operation: string) => {
    if (operation === 'remove_result' && !window.confirm('Remove this verified result from the rankings?')) return;
    setBusy(id);
    setStatus('');
    try {
      await moderate(session, id, operation);
      setReport(await getAdmin(session));
      setStatus('Moderation action saved.');
    } catch (error) { setStatus(message(error)); }
    finally { setBusy(''); }
  };
  return <>
    <button className="btn" onClick={close}>Back to account</button>
    {status && <p role="status">{status}</p>}
    {!report ? <p>{status ? 'Report unavailable.' : 'Loading administration…'}</p> : <>
      <h3>Online activity</h3>
      <dl className="online-metrics">{[
        ['Daily active', format(report.dau)], ['Monthly active', format(report.mau)], ['New today', format(report.newPlayers)],
        ['Returning today', format(report.returning)], ['Bowls started', format(report.started)], ['Bowls verified', format(report.completed)],
        ['Average ranked duration', report.averageDuration == null ? '—' : `${report.averageDuration} s`],
        ['30-day account conversion', report.conversion == null ? '—' : `${report.conversion}%`],
      ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <MetricGroup label="Retention" values={report.retention ?? {}} suffix="%" />
      <MetricGroup label="Traffic sources" values={report.sources} />
      <MetricGroup label="Score distribution (500-point buckets)" values={report.scores} />
      <MetricGroup label="Application errors" values={report.errors} />
      <h3>Flagged results</h3>
      {report.flags.length === 0 && <p>No flagged results.</p>}
      {report.flags.map((flag) => <section className="moderation-row" key={flag.id}>
        <h4>{displayName(flag.username)} · {flag.day}</h4>
        <p>{flag.flag} · {flag.status}{flag.score != null && ` · ${format(flag.score)} points`}</p>
        <div className="online-actions">
          <button className="btn" disabled={Boolean(busy)} onClick={() => void action(flag.id, 'clear_flag')}>Clear flag</button>
          <button className="btn" disabled={Boolean(busy)} onClick={() => void action(flag.id, 'reset_name')}>Reset username</button>
          {flag.status === 'verified' && <button className="btn" disabled={Boolean(busy)} onClick={() => void action(flag.id, 'remove_result')}>Remove result</button>}
        </div>
      </section>)}
    </>}
  </>;
}

function MetricGroup({ label, values, suffix = '' }: { label: string; values: Record<string, number>; suffix?: string }) {
  return <section><h3>{label}</h3>
    <dl className="online-metrics">{Object.entries(values).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{format(value)}{suffix}</dd></div>)}</dl>
    {Object.keys(values).length === 0 && <p>No data yet.</p>}
  </section>;
}
