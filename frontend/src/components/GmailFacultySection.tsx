import { Mail, Plus, RefreshCw, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import {
  getGoogleLoginUrl,
  type Course,
  type DiscoveredSender,
  type UserPreferences,
} from "../api/client";

interface GmailFacultySectionProps {
  gmailConnected: boolean;
  courses: Course[];
  preferences: UserPreferences | null;
  onCreateSubject: (payload: {
    name: string;
    faculty_email: string;
    semester?: string | null;
    subject_keywords?: string | null;
  }) => Promise<void>;
  onDiscoverSenders: () => Promise<DiscoveredSender[]>;
  onSyncGmail: () => Promise<void>;
  onRescanSubject: (courseId: number, name: string) => Promise<void>;
}

export function GmailFacultySection({
  gmailConnected,
  courses,
  preferences,
  onCreateSubject,
  onDiscoverSenders,
  onSyncGmail,
  onRescanSubject,
}: GmailFacultySectionProps) {
  const [name, setName] = useState("");
  const [facultyEmail, setFacultyEmail] = useState("");
  const [semester, setSemester] = useState<string>(preferences?.current_semester || "");
  const [keywords, setKeywords] = useState("");
  const [busy, setBusy] = useState(false);
  const [rescanningId, setRescanningId] = useState<number | null>(null);
  const [discoverBusy, setDiscoverBusy] = useState(false);
  const [discovered, setDiscovered] = useState<DiscoveredSender[]>([]);
  const [discoverError, setDiscoverError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const gmailSubjects = useMemo(
    () => courses.filter((c) => c.source === "gmail"),
    [courses]
  );

  const semesterOptions = useMemo(() => {
    const set = new Set<string>(preferences?.semesters || []);
    if (preferences?.current_semester) set.add(preferences.current_semester);
    return Array.from(set);
  }, [preferences?.semesters, preferences?.current_semester]);

  const handleCreate = async () => {
    if (!name.trim() || !facultyEmail.trim()) {
      setFormError("Enter both the subject name and faculty email address.");
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      await onCreateSubject({
        name: name.trim(),
        faculty_email: facultyEmail.trim(),
        semester: semester || null,
        subject_keywords: keywords.trim() || null,
      });
      setName("");
      setFacultyEmail("");
      setKeywords("");
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not add Gmail subject.");
    } finally {
      setBusy(false);
    }
  };

  const handleDiscover = async () => {
    setDiscoverBusy(true);
    setDiscoverError(null);
    try {
      const items = await onDiscoverSenders();
      setDiscovered(items);
      if (items.length === 0) {
        setDiscoverError("No non-Classroom senders found in your recent inbox.");
      }
    } catch (err) {
      setDiscoverError(
        err instanceof Error ? err.message : "Could not inspect recent Gmail senders."
      );
    } finally {
      setDiscoverBusy(false);
    }
  };

  return (
    <section className="border border-[#D9E0DB] bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#D9E0DB] bg-[#EEF1EC] px-5 py-3.5">
        <div className="flex items-center gap-2">
          <Mail className="h-4 w-4 text-[#0F6B54]" />
          <h2 className="text-sm font-semibold text-[#14211D]">
            Faculty emails (Gmail tracking)
          </h2>
        </div>
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#52625D]">
          <Sparkles className="h-3.5 w-3.5 text-[#0F6B54]" />
          <span>Extracts assignments, deadlines, and materials with Gemini</span>
        </span>
      </div>

      <div className="divide-y divide-[#D9E0DB]">
        {!gmailConnected ? (
          <div className="flex flex-col justify-between gap-3 bg-[#FFFBEB] px-5 py-4 sm:flex-row sm:items-center">
            <div>
              <p className="text-sm font-medium text-[#14211D]">
                Gmail read-only access is not granted yet
              </p>
              <p className="mt-0.5 text-xs text-[#52625D]">
                Reconnect your Google account once to let ClassHelper read faculty emails and
                skip Google Classroom duplicates.
              </p>
            </div>
            <a
              href={getGoogleLoginUrl()}
              className="inline-flex shrink-0 items-center gap-1.5 bg-[#0F6B54] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#0B5240]"
            >
              <Mail className="h-3.5 w-3.5" />
              <span>Reconnect with Gmail access</span>
            </a>
          </div>
        ) : null}

        <div className="px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-sm font-medium text-[#14211D]">
                Add a Gmail-only faculty subject
              </p>
              <p className="mt-0.5 text-xs text-[#52625D]">
                Emails from this faculty address will appear in Deadlines, Announcements, and
                Materials under the chosen semester.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={discoverBusy || !gmailConnected}
                onClick={() => void handleDiscover()}
                className="inline-flex items-center gap-1.5 border border-[#D9E0DB] bg-[#F7F8F5] px-3 py-1.5 text-xs font-medium text-[#14211D] hover:border-[#0F6B54] disabled:opacity-50"
              >
                <Mail className="h-3.5 w-3.5" />
                <span>{discoverBusy ? "Scanning inbox…" : "Discover recent senders"}</span>
              </button>
              {gmailSubjects.length > 0 && gmailConnected ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void onSyncGmail()}
                  className="inline-flex items-center gap-1.5 border border-[#D9E0DB] bg-white px-3 py-1.5 text-xs font-medium text-[#14211D] hover:border-[#0F6B54] disabled:opacity-50"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Check faculty mail</span>
                </button>
              ) : null}
            </div>
          </div>

          {discoverError ? (
            <p className="mt-3 border-l-4 border-l-[#B45309] bg-[#FFFBEB] px-3 py-2 text-xs text-[#B45309]">
              {discoverError}
            </p>
          ) : null}

          {discovered.length > 0 ? (
            <div className="mt-3 border border-[#D9E0DB] bg-[#F7F8F5]">
              <div className="border-b border-[#D9E0DB] px-3 py-2 text-xs font-medium text-[#52625D]">
                Recent non-Classroom senders (click Use to autofill)
              </div>
              <ul className="max-h-48 divide-y divide-[#D9E0DB] overflow-y-auto">
                {discovered.map((sender) => (
                  <li
                    key={sender.email}
                    className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-[#14211D]">
                        {sender.name} ({sender.email})
                      </p>
                      <p className="truncate text-[11px] text-[#52625D]">
                        {sender.sample_subject}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setFacultyEmail(sender.email);
                        if (!name.trim()) {
                          setName(sender.sample_subject.slice(0, 60));
                        }
                      }}
                      className="shrink-0 border border-[#D9E0DB] bg-white px-2.5 py-1 font-medium text-[#0F6B54] hover:border-[#0F6B54]"
                    >
                      Use
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleCreate();
            }}
            className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
          >
            <div>
              <label className="mb-1 block text-xs font-medium text-[#52625D]">
                Subject name
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Operating Systems"
                className="w-full border border-[#D9E0DB] bg-[#F7F8F5] px-2.5 py-1.5 text-xs text-[#14211D] placeholder:text-[#52625D]"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[#52625D]">
                Faculty email(s)
              </label>
              <input
                type="text"
                value={facultyEmail}
                onChange={(e) => setFacultyEmail(e.target.value)}
                placeholder="prof@college.edu.in"
                className="w-full border border-[#D9E0DB] bg-[#F7F8F5] px-2.5 py-1.5 text-xs text-[#14211D] placeholder:text-[#52625D]"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[#52625D]">
                Semester
              </label>
              <select
                aria-label="Gmail subject semester"
                value={semester}
                onChange={(e) => setSemester(e.target.value)}
                className="w-full border border-[#D9E0DB] bg-white px-2.5 py-1.5 text-xs text-[#14211D]"
              >
                <option value="">Uncategorized</option>
                {semesterOptions.map((sem) => (
                  <option key={sem} value={sem}>
                    {sem}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[#52625D]">
                Keywords (optional)
              </label>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={keywords}
                  onChange={(e) => setKeywords(e.target.value)}
                  placeholder="e.g. CS301, Lab"
                  className="min-w-0 flex-1 border border-[#D9E0DB] bg-[#F7F8F5] px-2.5 py-1.5 text-xs text-[#14211D] placeholder:text-[#52625D]"
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex shrink-0 items-center gap-1 bg-[#0F6B54] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0B5240] disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add</span>
                </button>
              </div>
            </div>
          </form>

          {formError ? (
            <p className="mt-2.5 text-xs text-[#B91C1C]">{formError}</p>
          ) : null}
        </div>

        {gmailSubjects.length > 0 ? (
          <div className="px-5 py-3.5">
            <p className="mb-2 text-xs font-medium text-[#52625D]">
              Active Gmail subjects ({gmailSubjects.length}) — assign semesters or delete in the
              list above
            </p>
            <ul className="divide-y divide-[#D9E0DB] border border-[#D9E0DB] bg-[#F7F8F5]">
              {gmailSubjects.map((c) => (
                <li
                  key={c.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                >
                  <div>
                    <span className="font-semibold text-[#14211D]">{c.name}</span>
                    <span className="ml-2 text-[#52625D]">{c.faculty_email}</span>
                    {c.subject_keywords ? (
                      <span className="ml-2 text-[11px] text-[#52625D]">
                        (keywords: {c.subject_keywords})
                      </span>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="border border-[#D9E0DB] bg-white px-2 py-0.5 text-[11px] text-[#52625D]">
                      {c.semester || "Uncategorized"}
                    </span>
                    <button
                      type="button"
                      disabled={!gmailConnected || rescanningId === c.id}
                      onClick={() => {
                        setRescanningId(c.id);
                        void onRescanSubject(c.id, c.name).finally(() =>
                          setRescanningId(null)
                        );
                      }}
                      className="inline-flex items-center gap-1 border border-[#D9E0DB] bg-white px-2.5 py-0.5 text-[11px] font-medium text-[#14211D] hover:border-[#0F6B54] disabled:opacity-50"
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span>{rescanningId === c.id ? "Re-scanning…" : "Re-scan"}</span>
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </section>
  );
}
