import { useEffect, useRef, useState } from 'react';
import { chefRank } from '../game/chef';
import { easternDateKey } from '../game/daily';
import { fmtRun } from '../game/speedrun';
import { currentSession, getAround, getBoard, type Around, type Board, type BoardRow, type Period } from '../online/client';
import { noStoredSession, useMe } from '../online/me';
import { Icon } from './Icon';
import { Loader } from './Loader';
import { displayName } from './PlacementLadder';
import { SplitTimer } from './SplitTimer';

export type BoardMode = 'ranked' | 'speedrun';

const PAGE = 10;
/** The server sends 20 rows at a time, and 25 of those pages. */
const FETCH = 20;
const LAST_PAGE = 25 * FETCH / PAGE - 1;

const format = (value: number) => value.toLocaleString();
const some = (value: number | null | undefined, show: (value: number) => string = format) => value == null ? '–' : show(value);
const many = (n: number, one: string) => `${format(n)} ${one}${n === 1 ? '' : 's'}`;
const ordinal = (n: number) => format(n) + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
/** "+7.54" behind the record. Counted in the hundredths on show, so the numbers always add up. */
const gap = (slow: number, fast: number) => fmtRun((Math.floor(slow / 10) - Math.floor(fast / 10)) * 10);

const relative = new Intl.RelativeTimeFormat('en', { style: 'narrow' });
function ago(day: string): string {
  const days = Math.max(0, Math.round((Date.parse(easternDateKey()) - Date.parse(day)) / 86_400_000));
  return !days ? 'Today' : days < 30 ? relative.format(-days, 'day') : days < 365 ? relative.format(-Math.floor(days / 30), 'month') : relative.format(-Math.floor(days / 365), 'year');
}

/** Both modes at once. `mode` is the one to bring into view where they don't fit side by side. */
export function Leaderboard({ mode }: { mode: BoardMode }) {
  return <>
    <div className="boards">
      <ModeBoard mode="speedrun" />
      <ModeBoard mode="ranked" focus={mode === 'ranked'} />
    </div>
    <p className="board-help">Today resets at midnight ET. <a href="/ranking/">How rankings work</a></p>
  </>;
}

function ModeBoard({ mode, focus = false }: { mode: BoardMode; focus?: boolean }) {
  const me = useMe();
  const speedrun = mode === 'speedrun';
  const [main, today]: Period[] = speedrun ? ['speed-all', 'speed'] : ['points', 'daily'];
  const [period, setPeriod] = useState(main);
  const [page, setPage] = useState(0);
  const [board, setBoard] = useState<Board | null>(null);
  /** Kept while other pages load: the record and totals are the same on all of them. */
  const [about, setAbout] = useState<Board | null>(null);
  const [failure, setFailure] = useState(false);
  const [retry, setRetry] = useState(0);
  /** The player's own place: null when not on the board, undefined until known. */
  const [place, setPlace] = useState<Around | null>();
  const section = useRef<HTMLElement>(null);
  const fetched = Math.floor(page * PAGE / FETCH);

  useEffect(() => { if (focus) section.current?.scrollIntoView({ block: 'start' }); }, [focus]);
  useEffect(() => {
    let active = true;
    setBoard(null);
    setFailure(false);
    getBoard(period, fetched).then((value) => { if (active) { setBoard(value); setAbout(value); } })
      .catch(() => { if (active) setFailure(true); });
    return () => { active = false; };
  }, [period, fetched, retry]);
  useEffect(() => {
    let active = true;
    setPlace(undefined);
    (async () => {
      const session = noStoredSession() ? null : await currentSession();
      const around = session ? await getAround(session, period) : null;
      if (active) setPlace(around);
    })().catch(() => { /* the board still works without it */ });
    return () => { active = false; };
  }, [period, retry]);

  const show = speedrun ? fmtRun : format;
  const record = about?.record;
  const start = page * PAGE - fetched * FETCH;
  const rows = board?.rows.slice(start, start + PAGE) ?? [];
  const more = !!board && page < LAST_PAGE && (board.rows.length > start + PAGE || board.more);
  const next = place?.rows.filter((row) => row.rank < place.place).at(-1);
  const myPage = place ? Math.floor(((place.rows.find((row) => row.me)?.pos ?? place.place) - 1) / PAGE) : 0;

  const sortable = (id: Period, label: string, className = '') => (
    <th scope="col" className={className} aria-sort={period === id ? (speedrun ? 'ascending' : 'descending') : undefined}>
      <button type="button" onClick={() => { setPeriod(id); setPage(0); }}>{label}</button>
    </th>
  );
  const perGame = (row: BoardRow) => row.total != null && row.games ? Math.round(row.total / row.games) : null;

  return <section ref={section} className={`board ${mode}`} aria-label={speedrun ? 'Speedrun' : 'Ranked'}>
    <header className="board-head">
      <h3>{speedrun ? 'Speedrun' : 'Ranked'}</h3>
      <p>{about?.players != null && `${many(about.players, speedrun ? 'runner' : 'player')} · ${many(about.games ?? 0, speedrun ? 'run' : 'game')}`}</p>
    </header>
    <div className="board-record">
      <div>
        <span>{speedrun ? 'World record' : 'Highest game'}</span>
        <b>{record ? displayName(record.username) : about ? 'Up for grabs' : ''}</b>
        {record?.day && <small>{ago(record.day)}</small>}
      </div>
      {speedrun ? <SplitTimer ms={record?.value ?? 0} size={44} /> : record && <strong>{format(record.value)}</strong>}
    </div>
    <div className={`board-you ${place ? 'on' : ''}`} aria-live="polite">
      {place ? <>
        <span>
          You’re <b>{ordinal(place.place)}</b> of {format(place.players)}{period === today && ' today'} with <b>{show(place.value)}</b>
          {next && <>, {speedrun ? gap(place.value, next.value) : format(next.value - place.value)} behind {ordinal(next.rank)}</>}
        </span>
        {board && myPage !== page && myPage <= LAST_PAGE && <button className="btn" onClick={() => setPage(myPage)}>Find me</button>}
      </> : place === null && `Finish a ${speedrun ? 'speedrun' : 'ranked game'}${period === today ? ' today' : ''} to get on this board.`}
    </div>
    <div className="board-list">
      {failure ? <div className="board-none" role="status"><p>This board couldn’t load.</p><button className="btn" onClick={() => setRetry(retry + 1)}>Try again</button></div>
        : !board ? <Loader label="Loading…" />
        : rows.length === 0 ? <p className="board-none">{speedrun ? 'No runs yet. Set the first time!' : 'No scores yet. Be the first!'}</p>
        : <table>
          <thead><tr>
            <th scope="col">Rank</th>
            <th scope="col">{speedrun ? 'Runner' : 'Player'}</th>
            {sortable(main, speedrun ? 'Time' : 'Points', 'main')}
            {speedrun && <th scope="col" className="extra">Behind</th>}
            {sortable(today, 'Today')}
            {speedrun ? <>
              <th scope="col" className="extra spare slim">Words</th>
              <th scope="col" className="extra slim">Runs</th>
              <th scope="col" className="extra">Date</th>
            </> : <>
              <th scope="col" className="extra">Best</th>
              <th scope="col" className="extra slim">Games</th>
              <th scope="col" className="extra">Average</th>
              <th scope="col" className="extra spare wide">Kitchen</th>
            </>}
          </tr></thead>
          <tbody>{rows.map((row) => {
            const total = (speedrun ? row.best : row.total) ?? (period === main ? row.value : null);
            const behind = !speedrun || total == null || !record ? '–' : total <= record.value ? 'WR' : `+${gap(total, record.value)}`;
            const sub = speedrun
              ? [behind, row.words != null && many(row.words, 'word'), row.games != null && many(row.games, 'run'), row.day && ago(row.day)]
              : [total != null && chefRank(total).title, row.best != null && `Best ${format(row.best)}`, row.games != null && many(row.games, 'game')];
            return <tr key={row.username} className={me?.username === row.username ? 'board-me' : undefined}>
              <td><span className={`board-place p${row.rank}`}>{row.rank <= 3 && <Icon name="trophy" size={2} />}{ordinal(row.rank)}</span></td>
              <td title={displayName(row.username)}>{displayName(row.username)}<small className="board-sub">{sub.filter(Boolean).join(' · ')}</small></td>
              <td className="main">{some(total, show)}</td>
              {speedrun && <td className={`extra ${behind === 'WR' ? 'wr' : 'behind'}`}>{behind}</td>}
              <td className={period === today ? 'sorted' : undefined}>{some(row.today ?? (period === today ? row.value : null), show)}</td>
              {speedrun ? <>
                <td className="extra spare">{some(row.words)}</td>
                <td className="extra">{some(row.games)}</td>
                <td className={`extra ${row.day === easternDateKey() ? 'new' : ''}`}>{row.day ? ago(row.day) : '–'}</td>
              </> : <>
                <td className="extra">{some(row.best)}</td>
                <td className="extra">{some(row.games)}</td>
                <td className="extra">{some(perGame(row))}</td>
                <td className="extra spare">{total == null ? '–' : chefRank(total).title}</td>
              </>}
            </tr>;
          })}</tbody>
        </table>}
    </div>
    {board && (page > 0 || more) && <nav className="board-pages" aria-label={`${speedrun ? 'Speedrun' : 'Ranked'} pages`}>
      <button className="btn" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
      <span>Page {page + 1}</span>
      <button className="btn" disabled={!more} onClick={() => setPage(page + 1)}>Next</button>
    </nav>}
  </section>;
}
