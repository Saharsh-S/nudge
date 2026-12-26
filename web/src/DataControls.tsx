import { useCallback, useEffect, useState } from "react";
import type { BackupInfo } from "../../server/backups.ts";
import { api } from "./api.ts";

type BackupsResponse = {
  backups: BackupInfo[];
  maxBackups: number;
  supported: boolean;
};

type LogResponse = {
  lines: string[];
};

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function DataControls({
  active,
  onDataChanged,
}: {
  active: boolean;
  onDataChanged: () => Promise<void>;
}) {
  const [backups, setBackups] = useState<BackupInfo[]>([]);
  const [maxBackups, setMaxBackups] = useState(14);
  const [supported, setSupported] = useState(true);
  const [busy, setBusy] = useState<"" | "backup" | "restore" | "export" | "delete">("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  const [pendingRestore, setPendingRestore] = useState<string | null>(null);
  const [confirmExport, setConfirmExport] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteWord, setDeleteWord] = useState("");

  const [logOpen, setLogOpen] = useState(false);
  const [logLines, setLogLines] = useState<string[]>([]);
  const [logLoading, setLogLoading] = useState(false);

  const loadBackups = useCallback(async () => {
    try {
      const data = await api<BackupsResponse>("GET", "/api/data/backups");
      setBackups(data.backups);
      setMaxBackups(data.maxBackups);
      setSupported(data.supported);
    } catch (cause) {
      setError((cause as Error).message);
    }
  }, []);

  const loadLog = useCallback(async () => {
    setLogLoading(true);
    try {
      const data = await api<LogResponse>("GET", "/api/data/log");
      setLogLines(data.lines);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setLogLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active) void loadBackups();
  }, [active, loadBackups]);

  useEffect(() => {
    if (logOpen) void loadLog();
  }, [logOpen, loadLog]);

  async function runBackup() {
    setBusy("backup");
    setError("");
    setStatus("");
    try {
      const result = await api<{ created: BackupInfo | null; backups: BackupInfo[] }>("POST", "/api/data/backups");
      setBackups(result.backups);
      setStatus(result.created ? `Saved backup ${result.created.name}.` : "Backup saved.");
      if (logOpen) void loadLog();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function runRestore(name: string) {
    setBusy("restore");
    setError("");
    setStatus("");
    try {
      await api("POST", "/api/data/restore", { name });
      setPendingRestore(null);
      setStatus(`Restored ${name}.`);
      await onDataChanged();
      await loadBackups();
      if (logOpen) void loadLog();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function runExport() {
    setBusy("export");
    setError("");
    setStatus("");
    try {
      const response = await fetch("/api/data/export");
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? "Could not export your data.");
      }
      const blob = await response.blob();
      const disposition = response.headers.get("content-disposition") ?? "";
      const match = /filename="([^"]+)"/.exec(disposition);
      const filename = match?.[1] ?? `coffeechat-export-${new Date().toISOString().slice(0, 10)}.json`;
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setConfirmExport(false);
      setStatus(`Exported ${filename}.`);
      if (logOpen) void loadLog();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function runDeleteAll() {
    if (deleteWord.trim() !== "DELETE") return;
    setBusy("delete");
    setError("");
    setStatus("");
    try {
      await api("POST", "/api/data/delete", { confirm: "DELETE" });
      setConfirmDelete(false);
      setDeleteWord("");
      await onDataChanged();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="data-controls">
      <h3>Your data &amp; backups</h3>
      <p className="note">
        Automatic daily backup on this computer, keeping the last {maxBackups}. Nothing is synced to the cloud.
      </p>

      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      {status && (
        <p role="status" className="note">
          {status}
        </p>
      )}

      <div className="card">
        <div className="data-head">
          <strong>Backups</strong>
          <button type="button" disabled={busy !== "" || !supported} onClick={() => void runBackup()}>
            {busy === "backup" ? "Backing up…" : "Back up now"}
          </button>
        </div>

        {backups.length === 0 ? (
          <p className="note">No backups yet. The app takes one automatically each day.</p>
        ) : (
          <ul className="backup-list">
            {backups.map((item) => (
              <li key={item.name} className="backup-item">
                <div className="backup-meta">
                  <span className="backup-name">{item.name}</span>
                  <span className="note">
                    {formatDate(item.createdAt)} · {formatSize(item.sizeBytes)}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={busy !== ""}
                  onClick={() => setPendingRestore(pendingRestore === item.name ? null : item.name)}
                >
                  Restore
                </button>
              </li>
            ))}
          </ul>
        )}

        {pendingRestore && (
          <div className="confirm-box" role="region" aria-label="Confirm restore">
            <p>
              <strong>Restore {pendingRestore}?</strong> Your current database will be closed and replaced by this
              backup.
            </p>
            <div className="actions">
              <button
                type="button"
                className="primary"
                disabled={busy !== ""}
                onClick={() => void runRestore(pendingRestore)}
              >
                {busy === "restore" ? "Restoring…" : "Confirm restore"}
              </button>
              <button type="button" disabled={busy !== ""} onClick={() => setPendingRestore(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="card">
        <div className="data-head">
          <strong>Full export</strong>
          {!confirmExport && (
            <button type="button" disabled={busy !== ""} onClick={() => setConfirmExport(true)}>
              Export all my data
            </button>
          )}
        </div>
        <p className="note">
          Save a readable JSON copy of your samples, voice profile, people, drafts, and trial notes. API keys are never
          exported.
        </p>
        {confirmExport && (
          <div className="confirm-box" role="region" aria-label="Confirm export">
            <p>Download a JSON file containing all of your local CoffeeChat AI data?</p>
            <div className="actions">
              <button type="button" className="primary" disabled={busy !== ""} onClick={() => void runExport()}>
                {busy === "export" ? "Exporting…" : "Download JSON"}
              </button>
              <button type="button" disabled={busy !== ""} onClick={() => setConfirmExport(false)}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>

      <details
        className="card log-details"
        open={logOpen}
        onToggle={(event) => setLogOpen((event.currentTarget as HTMLDetailsElement).open)}
      >
        <summary>Activity log</summary>
        <p className="note">
          Readable events and token counts only. Message text, pasted profiles, and API keys are never logged.
        </p>
        <div className="actions">
          <button type="button" disabled={logLoading} onClick={() => void loadLog()}>
            {logLoading ? "Refreshing…" : "Refresh log"}
          </button>
        </div>
        <pre className="log-box">{logLines.length > 0 ? logLines.join("\n") : "No log entries yet."}</pre>
      </details>

      <div className="card danger-card">
        <strong>Delete all my data</strong>
        <p className="note">
          Permanently deletes your database, all backups, the activity log, and saved API keys on this computer.
        </p>
        {!confirmDelete ? (
          <div className="actions">
            <button
              type="button"
              className="danger"
              disabled={busy !== "" || !supported}
              onClick={() => setConfirmDelete(true)}
            >
              Delete all my data
            </button>
          </div>
        ) : (
          <div className="confirm-box" role="region" aria-label="Confirm delete all data">
            <p>
              <strong>This can&apos;t be undone.</strong> Type <code>DELETE</code> to confirm removing your database,
              backups, log, and saved API keys.
            </p>
            <input
              type="text"
              value={deleteWord}
              placeholder="Type DELETE"
              aria-label="Type DELETE to confirm"
              onChange={(event) => setDeleteWord(event.target.value)}
            />
            <div className="actions">
              <button
                type="button"
                className="danger"
                disabled={busy !== "" || deleteWord.trim() !== "DELETE"}
                onClick={() => void runDeleteAll()}
              >
                {busy === "delete" ? "Deleting…" : "Permanently delete everything"}
              </button>
              <button
                type="button"
                disabled={busy !== ""}
                onClick={() => {
                  setConfirmDelete(false);
                  setDeleteWord("");
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
