import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Session } from '@supabase/supabase-js';
import {
  authClient, currentSession, ensureGuest, getAdmin, getBoard, getProfile, googleSignInAvailable, moderate, onlineEnabled, setUsername,
  type AdminReport, type Board, type Period, type PlayerProfile,
} from '../online/client';
import { captchaToken } from '../online/captcha';
import { clearAuthError, shouldRetryGoogleSignIn, startGoogleSignIn, type AuthReturn } from '../online/auth-flow';
import { bowlNumber, formatBowlNumber } from '../game/daily';
import { chefRank } from '../game/chef';
import { rememberMe, useMe } from '../online/me';
import { ChefProgress } from './PointsPanel';
import { Icon } from './Icon';
import { Loader } from './Loader';

const periods: [Period, string, string][] = [
  ['daily', 'Daily', 'Your first ranked run of today’s bowl.'],
  ['weekly', 'Weekly', 'Best ranked run this week.'],
  ['all', 'Best ever', 'Best ranked run of all time.'],
  ['points', 'Lifetime', 'Every verified bowl adds points: daily, practice and 1v1. Daily streaks multiply them.'],
  ['skill', 'Skill', 'Average daily placing over your last 10 ranked bowls.'],
];
const message = (error: unknown) => error instanceof Error ? error.message : 'Online play is temporarily unavailable.';
const format = (value: number) => value.toLocaleString();
const displayName = (name: string) => name.startsWith('guest_') ? `Guest ${name.slice(-7).toUpperCase()}` : name;

export default function OnlineDialog({ screen, bowl, authReturn, focusName = false, onClose }: {
  screen: 'leaderboard' | 'account'; bowl: number; authReturn: AuthReturn | null; focusName?: boolean; onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => { dialog?.close(); };
  }, []);
  return (
    <dialog ref={ref} className="panel online-dialog" aria-labelledby="online-title" onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <header className="online-head">
        <h2 id="online-title">{screen === 'leaderboard' ? 'Leaderboard' : 'Your account'}</h2>
        <button type="button" className="btn close-btn" onClick={onClose}>Close</button>
      </header>
      {!onlineEnabled ? <p>Online play is unavailable. You can still play on this device.</p>
        : screen === 'leaderboard' ? <Leaderboard bowl={bowl} /> : <Account authReturn={authReturn} focusName={focusName} />}
    </dialog>
  );
}

function Leaderboard({ bowl }: { bowl: number }) {
  const me = useMe();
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
    <div className="online-actions board-tabs" aria-label="Leaderboard period">
      {periods.map(([id, label]) => <button key={id} className="btn" aria-pressed={period === id}
        onClick={() => { setPeriod(id); setPage(0); }}>{label}</button>)}
    </div>
    {period === 'daily' && <h3 className="board-bowl">Daily Bowl {formatBowlNumber(bowl)}</h3>}
    <p className="board-note">{periods.find(([id]) => id === period)![2]}</p>
    {failure ? <div role="status"><p>{failure}</p><button className="btn" onClick={() => setRetry(retry + 1)}>Try again</button></div>
      : !board ? <Loader label="Loading scores…" />
      : board.rows.length === 0 ? <p>No verified results for this period yet.</p>
      : <table>
        <thead><tr><th scope="col">Place</th><th scope="col">Player</th>
          <th scope="col">{period === 'skill' ? 'Rating' : period === 'points' ? 'Points' : 'Score'}</th></tr></thead>
        <tbody>{board.rows.map((row) => <tr key={row.username} className={me?.username === row.username ? 'board-me' : undefined}>
          <td>{row.rank <= 3 ? <span className={`medal m${row.rank}`}>{row.rank}</span> : row.rank}</td>
          <td>{displayName(row.username)}{me?.username === row.username && <b className="you"> (you)</b>}
            {row.division && <small>{row.division}</small>}</td>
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

function Account({ authReturn, focusName }: { authReturn: AuthReturn | null; focusName: boolean }) {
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
  const [profileTried, setProfileTried] = useState(false);
  const [admin, setAdmin] = useState(false);
  const [existing, setExisting] = useState(false);
  const [googleAvailable, setGoogleAvailable] = useState<boolean | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const focused = useRef(false);
  // Everything is gathered before the page shows, so nothing moves under the player's finger.
  const loading = !ready || (session ? !profile && !profileTried : false) || (googleAvailable === null && (!session || session.user.is_anonymous));
  // The results screen's "Pick a username" shortcut lands on the name field once the profile is in.
  useEffect(() => {
    if (!focusName || !profile || loading || focused.current || !nameInput.current) return;
    focused.current = true;
    nameInput.current.scrollIntoView({ block: 'center' });
    nameInput.current.focus();
  }, [focusName, profile, loading]);

  useEffect(() => {
    let active = true;
    currentSession().then(async (value) => {
      if (!active) return;
      setSession(value);
      if (!authReturn) return;
      if (authReturn.failed) clearAuthError();
      if (shouldRetryGoogleSignIn(authReturn, value)) {
        setStatus('Signing in with Google…');
        await startGoogleSignIn();
        return;
      }
      setStatus(!authReturn.failed && value && !value.user.is_anonymous
        ? 'Signed in to Word Soup.'
        : 'Sign-in did not finish. Request a new email or try signing in again in this browser.');
    })
      .catch((error: unknown) => { if (active) setStatus(message(error)); })
      .finally(() => { if (active) setReady(true); });
    googleSignInAvailable().catch(() => false).then((available) => { if (active) setGoogleAvailable(available); });
    return () => { active = false; };
  }, [authReturn]);

  useEffect(() => {
    if (!session) { setProfile(null); return; }
    let active = true;
    getProfile(session, offset).then((value) => {
      if (active) {
        setProfile(value);
        rememberMe(value);
        setName(value.username.startsWith('guest_') ? '' : value.username);
      }
    }).catch((error) => { if (active) setStatus(message(error)); })
      .finally(() => { if (active) setProfileTried(true); });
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
    const guestId = session?.user.is_anonymous && !existing ? session.user.id : undefined;
    void run(() => startGoogleSignIn(guestId));
  }

  if (admin && profile?.admin && session) return <Admin session={session} close={() => setAdmin(false)} />;
  if (loading) return <Loader label={status || 'Loading account…'} />;
  const guest = !session || session.user.is_anonymous;
  const points = profile?.points ?? 0;
  return <>
    {status && <p role="status" className="dialog-status">{status}</p>}
    {session && profile && <>
      <section className="profile-card">
        <div className="avatar" aria-hidden="true">{displayName(profile.username).slice(0, 1).toUpperCase()}</div>
        <div className="profile-id">
          <h3>{displayName(profile.username)}</h3>
          <div className="profile-badges">
            <span className="badge chef">{chefRank(points).title}</span>
            <span className={`badge ${guest ? 'warn' : 'ok'}`}>{guest ? 'Guest' : 'Saved account'}</span>
            {(profile.streak ?? 0) > 0 && <span className="badge streak">{profile.streak}-day streak</span>}
          </div>
        </div>
      </section>
      <ChefProgress points={points} />
      {(profile.multiplier ?? 1) > 1 && <p className="board-note">Your streak multiplies points ×{(profile.multiplier ?? 1).toFixed(1)}.</p>}
      {profile.bonusToday && <p className="board-note">
        Bowls earning points today: practice {profile.bonusToday.practice}/10 · 1v1 {profile.bonusToday.versus}/10
      </p>}
      <dl className="online-metrics">
        <div><dt>Verified bowls</dt><dd>{format(profile.games)}</dd></div>
        <div><dt>Words served</dt><dd>{format(profile.words)}</dd></div>
        <div><dt>Personal best</dt><dd>{format(profile.best)}</dd></div>
        <div><dt>Skill division</dt><dd>{profile.division ? `${profile.division} · ${profile.rating}` : 'Provisional'}</dd></div>
      </dl>
      {profile.rating !== null && profile.rating < 95 && <p className="board-note">{nextDivision(profile.rating)}</p>}
      <form className="online-form name-form" onSubmit={(event) => {
        event.preventDefault();
        void run(async () => {
          await setUsername(session, name);
          setReload((value) => value + 1);
          setStatus('Username updated.');
        });
      }}>
        <label htmlFor="player-name">Public username</label>
        <div className="field-row">
          <input id="player-name" ref={nameInput} value={name} onChange={(event) => setName(event.target.value)} minLength={3} maxLength={20}
            pattern="[A-Za-z0-9_]{3,20}" autoComplete="nickname" placeholder="pick_a_name" required />
          <button className="btn" disabled={busy}>Save username</button>
        </div>
        <small>3–20 letters, numbers or underscores. Shown on leaderboards.</small>
      </form>
      {profile.history.length > 0 && <>
        <h3>Match history</h3>
        <table><thead><tr><th scope="col">Bowl</th><th scope="col">Score</th><th scope="col">Words</th><th scope="col">Points</th></tr></thead>
          <tbody>{profile.history.slice(0, 20).map((run) => <tr key={run.day}>
            <td>{formatBowlNumber(bowlNumber(run.day))} <small>{run.day}</small></td><td>{format(run.score)}</td>
            <td>{run.summary.wordCount}</td><td>{run.points != null ? `+${format(run.points)}` : '—'}</td>
          </tr>)}</tbody>
        </table>
        <div className="online-actions">
          {offset > 0 && <button className="btn" onClick={() => setOffset(offset - 20)}>Newer</button>}
          {profile.history.length > 20 && offset < 1000 && <button className="btn" onClick={() => setOffset(offset + 20)}>Older</button>}
        </div>
      </>}
      {profile.admin && <button className="btn" onClick={() => setAdmin(true)}>Administration</button>}
    </>}
    {guest && <section className="signin-card">
      <div className="signin-hero">
        <Icon name="star" size={3} />
        <h3>{existing ? 'Sign in to your account' : session ? 'Save your progress' : 'Join the kitchen'}</h3>
        <p>{existing ? 'This browser will switch to that account and show its progress.'
          : session ? 'Connect a new sign-in to keep your guest progress. A Google login already linked to Word Soup opens that account.'
            : 'Sign in to save your points, streak and rank, or jump straight in as a guest.'}</p>
      </div>
      <button className="btn btn-google" disabled={busy || googleAvailable !== true} onClick={google}>
        <Icon name="google" size={3} /> {session && !existing ? 'Connect Google' : 'Continue with Google'}
      </button>
      {googleAvailable === false && <p className="board-note">Google sign-in is currently unavailable.</p>}
      <div className="or-divider"><span>or with email</span></div>
      <form className="online-form signin-form" onSubmit={(event) => { void emailAction(event); }}>
        <label htmlFor="account-email">Email address</label>
        <input id="account-email" type="email" autoComplete="email" required readOnly={Boolean(pending)}
          placeholder="you@example.com" value={email} onChange={(event) => setEmail(event.target.value)} />
        {pending && <>
          <label htmlFor="email-code">Email code</label>
          <input id="email-code" className="code-input" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]+" value={otp}
            onChange={(event) => setOtp(event.target.value)} placeholder="••••••" required />
        </>}
        <button className="btn btn-primary btn-wide" disabled={busy}>{pending ? 'Verify code' : 'Send sign-in email'}</button>
        {pending && <button type="button" className="link-btn" disabled={busy} onClick={() => {
          setPending(null);
          setOtp('');
          setStatus('');
        }}>Change email</button>}
      </form>
      <div className="signin-foot">
        {session && <button className="link-btn" disabled={busy || Boolean(pending)} onClick={() => setExisting(!existing)}>
          {existing ? 'Keep this guest' : 'Use an existing account'}
        </button>}
        {!session && <button className="btn btn-wide" disabled={busy} onClick={() => void run(async () => setSession(await ensureGuest()))}>Continue as guest</button>}
      </div>
    </section>}
    {session && !session.user.is_anonymous && <button className="btn signout" disabled={busy} onClick={() => void run(async () => {
      const { error } = await (await authClient()).auth.signOut({ scope: 'local' });
      if (error) throw error;
      setSession(null);
      setOffset(0);
    })}>Sign out</button>}
  </>;
}

function nextDivision(rating: number): string {
  const tier = ([[40, 'Silver'], [60, 'Gold'], [80, 'Platinum'], [95, 'Diamond']] as const)
    .find(([threshold]) => rating < threshold);
  if (!tier) return '';
  const remaining = Math.ceil((tier[0] - rating) * 100) / 100;
  return `${remaining.toLocaleString()} rating points to ${tier[1]}.`;
}

const leaveLabels = {
  quit: 'Quit', paused: 'Paused', hidden: 'Switched away', closed: 'Closed the page', check: 'Score check failed', unknown: 'Unknown',
};
/** Seconds into the bowl, by the start of each range. */
const leaveTimes: Record<number, string> = { 0: '0–9 s', 10: '10–29 s', 30: '30–59 s', 60: '60–90 s' };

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
    {!report ? (status ? <p>Report unavailable.</p> : <Loader label="Loading administration…" />) : <>
      <h3>Online activity</h3>
      <p>Active players finished a verified bowl. Your own accounts are left out.</p>
      <dl className="online-metrics">{[
        ['Daily active', format(report.dau)], ['Monthly active', format(report.mau)], ['New today', format(report.newPlayers)],
        ['Returning today', format(report.returning)], ['Total bowls', report.totalBowls == null ? '—' : format(report.totalBowls)],
        ['Ranked started today', format(report.started)], ['Ranked verified today', format(report.completed)],
        ['Average ranked duration', report.averageDuration == null ? '—' : `${report.averageDuration} s`],
        ['30-day account conversion', report.conversion == null ? '—' : `${report.conversion}%`],
      ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <MetricGroup label="Retention" values={report.retention ?? {}} suffix="%" />
      <MetricGroup label="Traffic sources" values={report.sources} />
      <MetricGroup label="Score distribution (500-point buckets)" values={report.scores} />
      <MetricGroup label="Unfinished ranked bowls (7 days)" values={Object.fromEntries((report.unfinished ?? []).map((row) =>
        [leaveLabels[row.reason] + (row.from == null ? '' : `, ${leaveTimes[row.from]}`), row.total]))} />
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
