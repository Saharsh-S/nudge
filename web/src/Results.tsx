import { useCallback, useEffect, useState } from "react";
import { type Group, MIN_GROUP, REPLY_DAYS, type Results as Data } from "../../server/resultTypes.ts";
import { api } from "./api.ts";

const RECENT = 8;
const showDay = (day: string) =>
  new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });

/** Time spent, and what came of it. Only counts; it never says why. */
export function Results({ active }: { active: boolean }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [all, setAll] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api<Data>("GET", "/api/results"));
      setError("");
    } catch (cause) {
      setError((cause as Error).message);
    }
  }, []);
  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  if (error) {
    return (
      <div role="alert" className="card">
        <p>{error}</p>
        <button type="button" onClick={() => void load()}>
          Retry
        </button>
      </div>
    );
  }
  if (!data) return null;
  const { weeks, total, overall, waiting, comparisons } = data;
  if (weeks.length === 0) {
    return (
      <section>
        <h2>Results</h2>
        <p>Nothing to count yet. Mark a message as sent, and it will show up here.</p>
      </section>
    );
  }
  return (
    <section className="results">
      <h2>Results</h2>
      <h3>By week</h3>
      <table>
        <thead>
          <tr>
            <th scope="col">Week of</th>
            <th scope="col">Sent</th>
            <th scope="col">Minutes</th>
            <th scope="col">Replied</th>
            <th scope="col">Booked</th>
            <th scope="col">Met</th>
          </tr>
        </thead>
        <tbody>
          {(all ? weeks : weeks.slice(0, RECENT)).map((week) => (
            <Row key={week.start} label={showDay(week.start)} counts={week} />
          ))}
        </tbody>
        <tfoot>
          <Row label="All time" counts={total} />
        </tfoot>
      </table>
      {weeks.length > RECENT && (
        <button type="button" className="quiet" onClick={() => setAll(!all)}>
          {all ? "Show fewer weeks" : `Show all ${weeks.length} weeks`}
        </button>
      )}
      <p className="note">
        Minutes is the median active time per message, from the {total.timed} of {total.sent} that were timed. Replied,
        booked and met count each person once, in the week you recorded it for.
      </p>

      <h3>Reply rate</h3>
      <p className="note">
        Only messages at least {REPLY_DAYS} days old count, so recent ones don't lower it.
        {waiting > 0 && ` ${waiting} ${waiting === 1 ? "is" : "are"} too new.`} An answer counts for the last message
        sent before it. A group needs {MIN_GROUP} messages before I show a percentage.
      </p>
      <Rates title="Everything" groups={[overall]} />
      {comparisons.map(({ title, groups }) => groups.length > 0 && <Rates key={title} title={title} groups={groups} />)}
      <p className="note">These are counts, not causes. Who you wrote to may matter more than how.</p>

      <p className="actions">
        <a href="/api/results/weeks.csv" download>
          Download weeks (CSV)
        </a>
        <a href="/api/results/replies.csv" download>
          Download reply rates (CSV)
        </a>
      </p>
    </section>
  );
}

function Row({ label, counts }: { label: string; counts: Data["total"] }) {
  return (
    <tr>
      <th scope="row">{label}</th>
      <td>{counts.sent}</td>
      <td>{counts.minutes ?? "–"}</td>
      <td>{counts.replied}</td>
      <td>{counts.booked}</td>
      <td>{counts.met}</td>
    </tr>
  );
}

function Rates({ title, groups }: { title: string; groups: Group[] }) {
  return (
    <>
      <h4>{title}</h4>
      <ul className="rates">
        {groups.map(({ label, messages, answered, rate }) => (
          <li key={label}>
            <span>{label}</span>
            <span>
              {rate === null ? <span className="note">Too early to tell</span> : <strong>{rate}%</strong>}{" "}
              <span className="note">
                {answered} of {messages} answered
              </span>
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}
