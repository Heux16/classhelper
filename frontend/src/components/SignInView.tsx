import { AlertTriangle, BellRing, BookOpen, CalendarClock, ShieldCheck } from "lucide-react";
import { getGoogleLoginUrl } from "../api/client";

function describeAuthError(params: URLSearchParams): { title: string; detail: string } | null {
  const code = params.get("auth_error");
  if (!code) return null;

  if (code === "domain_not_allowed") {
    const allowed = params.get("allowed") || ".edu.in";
    const email = params.get("email");
    return {
      title: "Institution email required",
      detail: email
        ? `Signed-in account (${email}) does not end with ${allowed}. Choose your ${allowed} Google Classroom account when signing in.`
        : `Only Google accounts ending with ${allowed} can connect to this workspace.`,
    };
  }
  if (code === "invalid_state") {
    return {
      title: "Sign-in session expired",
      detail: "The OAuth verification cookie expired or was blocked. Start the sign-in flow again.",
    };
  }
  if (code === "oauth_denied") {
    return {
      title: "Google sign-in cancelled",
      detail: "Permission was not granted to read Google Classroom courses and assignments.",
    };
  }
  return {
    title: "Could not complete Google sign-in",
    detail: "Verify your Google OAuth configuration and try connecting again.",
  };
}

export function SignInView() {
  const searchParams = new URLSearchParams(window.location.search);
  const authError = describeAuthError(searchParams);

  return (
    <div className="min-h-screen bg-[#F7F8F5] text-[#14211D]">
      <div className="mx-auto flex min-h-screen max-w-5xl flex-col justify-between px-6 py-10 md:px-10">
        <header className="flex items-center justify-between border-b border-[#D9E0DB] pb-5">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-8 w-8 items-center justify-center bg-[#0F6B54] text-sm font-semibold text-white">
              CH
            </span>
            <span className="font-display text-xl font-semibold tracking-tight">
              ClassHelper
            </span>
          </div>
          <span className="text-xs font-medium text-[#52625D]">
            Google Classroom tracker
          </span>
        </header>

        <main className="my-auto grid gap-10 py-10 md:grid-cols-[1.25fr_0.95fr] md:items-start">
          <section>
            <h1 className="font-display text-4xl leading-tight font-medium tracking-tight text-[#14211D] md:text-5xl">
              Every Classroom deadline and post in one calm ledger.
            </h1>
            <p className="mt-4 max-w-xl text-base leading-relaxed text-[#52625D]">
              Connect your institution Google Classroom account to track assignment due dates
              with live countdowns, receive browser push alerts when teachers post updates, and
              never miss a 24-hour or 2-hour submission reminder.
            </p>

            {authError ? (
              <div
                role="alert"
                className="mt-6 flex items-start gap-3 border border-[#B91C1C]/30 border-l-4 border-l-[#B91C1C] bg-[#FEF2F2] px-4 py-3.5 text-sm"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#B91C1C]" />
                <div>
                  <p className="font-semibold text-[#14211D]">{authError.title}</p>
                  <p className="mt-1 text-[#52625D]">{authError.detail}</p>
                </div>
              </div>
            ) : null}

            <div className="mt-8 flex flex-wrap items-center gap-4">
              <a
                href={getGoogleLoginUrl()}
                className="inline-flex items-center gap-2.5 bg-[#0F6B54] px-5 py-3 text-sm font-medium text-white transition-colors hover:bg-[#0B5240]"
              >
                <BookOpen className="h-4 w-4" />
                <span>Connect Google Classroom</span>
              </a>
              <span className="text-xs text-[#52625D]">
                Requires an institutional .edu.in Google account
              </span>
            </div>
          </section>

          <aside className="border border-[#D9E0DB] bg-white">
            <div className="border-b border-[#D9E0DB] bg-[#EEF1EC] px-5 py-3.5">
              <h2 className="text-sm font-semibold text-[#14211D]">
                What ClassHelper watches for you
              </h2>
            </div>
            <ul className="divide-y divide-[#D9E0DB]">
              <li className="flex items-start gap-3.5 px-5 py-4">
                <CalendarClock className="mt-0.5 h-4 w-4 shrink-0 text-[#0F6B54]" />
                <div>
                  <p className="text-sm font-medium text-[#14211D]">
                    Assignment deadlines and submission state
                  </p>
                  <p className="mt-0.5 text-xs text-[#52625D]">
                    Groups missing, due-soon, upcoming, and turned-in work with live countdowns.
                  </p>
                </div>
              </li>
              <li className="flex items-start gap-3.5 px-5 py-4">
                <BellRing className="mt-0.5 h-4 w-4 shrink-0 text-[#0F6B54]" />
                <div>
                  <p className="text-sm font-medium text-[#14211D]">
                    Instant alerts and deadline reminders
                  </p>
                  <p className="mt-0.5 text-xs text-[#52625D]">
                    In-app notifications and browser Web Push for new posts plus 24h and 2h due alerts.
                  </p>
                </div>
              </li>
              <li className="flex items-start gap-3.5 px-5 py-4">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#0F6B54]" />
                <div>
                  <p className="text-sm font-medium text-[#14211D]">
                    Read-only Classroom permissions
                  </p>
                  <p className="mt-0.5 text-xs text-[#52625D]">
                    Reads your courses, coursework, announcements, and materials without modifying your classes.
                  </p>
                </div>
              </li>
            </ul>
          </aside>
        </main>

        <footer className="border-t border-[#D9E0DB] pt-4 text-xs text-[#52625D]">
          ClassHelper syncs active courses automatically and runs local deadline checks every minute.
        </footer>
      </div>
    </div>
  );
}
