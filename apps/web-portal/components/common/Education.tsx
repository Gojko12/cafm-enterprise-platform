"use client";

// V102 (MASTER_SPEC Section 152) Educational mode UI, phase 1:
// - EduModeToggle: the top-bar switch that turns educational mode on/off.
// - EduHintBanner: the per-view "what am I seeing" hint banner (dismissable).
// - EduAskFab: the floating ask/suggest panel; captures the view link and an
//   optional compressed screenshot, stores the record in the site state
//   (eduQuestions / eduIdeas kinds) and shows the asker their recent questions
//   plus any admin answer.
// - EduFeedbackPanel: the admin list of questions and ideas with status and
//   answer handling.
import React, { useEffect, useMemo, useState } from "react";
import { usePathname } from "next/navigation";
import { GraduationCap, X } from "lucide-react";
import { useActiveUserPermissions, useCafmStore } from "@/lib/cafm-store";
import { useSiteContext } from "@/lib/contexts/SiteContext";
import type { DemoData } from "@/lib/cafm-data";
import {
  EDU_MODE_EVENT, EduIdea, EduQuestion, appendEduItem, compressImageToJpeg,
  dismissHint, hintFor, isEduModeOn, isHintDismissed, setEduMode, viewLabelFor,
} from "@/lib/education";

export function useEduMode(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const sync = () => setOn(isEduModeOn());
    sync();
    window.addEventListener(EDU_MODE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => { window.removeEventListener(EDU_MODE_EVENT, sync); window.removeEventListener("storage", sync); };
  }, []);
  return on;
}

export function EduModeToggle() {
  const on = useEduMode();
  return (
    <button type="button" onClick={() => setEduMode(!on)} title="Educational mode: shows a short explanation on every view and adds an ask/suggest button."
      className={`flex items-center gap-1.5 rounded border px-3 py-2 text-sm ${on ? "bg-amber-100 border-amber-400 text-amber-900 font-semibold" : "bg-white"}`}>
      <GraduationCap size={15} /> Learn
    </button>
  );
}

export function EduHintBanner() {
  const pathname = usePathname() ?? "/";
  const on = useEduMode();
  const hint = useMemo(() => hintFor(pathname), [pathname]);
  const [dismissed, setDismissed] = useState(true);
  useEffect(() => { setDismissed(isHintDismissed(pathname)); }, [pathname]);
  if (!on || !hint || dismissed) return null;
  return (
    <div className="px-4 pt-4 lg:px-6 lg:pt-6">
      <div className="mb-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
        <div className="mb-1 flex items-center justify-between">
          <span className="flex items-center gap-1.5 font-semibold"><GraduationCap size={15} /> {hint.title}: what you are seeing</span>
          <button type="button" onClick={() => { dismissHint(pathname); setDismissed(true); }} className="rounded px-2 py-0.5 text-xs font-semibold hover:bg-amber-100">Got it</button>
        </div>
        <ul className="list-inside list-disc space-y-0.5">
          {hint.lines.map((line, index) => <li key={index}>{line}</li>)}
        </ul>
      </div>
    </div>
  );
}

export function EduAskFab() {
  const pathname = usePathname() ?? "/";
  const on = useEduMode();
  const { data, setData } = useCafmStore();
  const { activeSiteId, activePerson } = useSiteContext();
  const { profile } = useActiveUserPermissions();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"question" | "idea">("question");
  const [text, setText] = useState("");
  const [screenshot, setScreenshot] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!on) return null;
  const viewLabel = viewLabelFor(pathname);
  const actorName = profile?.fullName?.trim() || activePerson;
  const submit = async () => {
    if (!text.trim()) { setError("Please write your question or idea first."); return; }
    setBusy(true);
    setError("");
    try {
      const base = { id: crypto.randomUUID(), siteId: activeSiteId, route: pathname, viewLabel, text: text.trim(),
        ...(screenshot ? { screenshotDataUrl: screenshot } : {}), actorId: activePerson, actorName, createdAt: new Date().toISOString() };
      setData((current: DemoData): DemoData => tab === "question"
        ? { ...current, eduQuestions: appendEduItem(current.eduQuestions, { ...base, status: "open" } as EduQuestion) }
        : { ...current, eduIdeas: appendEduItem(current.eduIdeas, { ...base, status: "new" } as EduIdea) });
      setText(""); setScreenshot(""); setTab("question");
    } catch { setError("Could not attach the screenshot. Try a smaller image or send without it."); }
    finally { setBusy(false); }
  };
  const pickScreenshot = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try { setScreenshot(await compressImageToJpeg(file)); setError(""); }
    catch { setError("Could not attach the screenshot. Try a different image."); }
    finally { setBusy(false); }
  };
  const mine = (data.eduQuestions ?? []).filter((item) => item.actorId === activePerson || item.actorName === actorName).slice(-5).reverse();
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}
        className="fixed bottom-4 right-4 z-40 flex items-center gap-1.5 rounded-full bg-amber-500 px-4 py-2.5 text-sm font-semibold text-white shadow-lg hover:bg-amber-600">
        <GraduationCap size={16} /> Ask / Suggest
      </button>
      {open && (
        <div role="dialog" aria-modal="true" aria-label="Ask a question or suggest an idea" className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="flex max-h-[85vh] w-full max-w-xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b px-4 py-2 text-sm">
              <span className="font-bold">Ask about: {viewLabel}</span>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="rounded p-1 hover:bg-slate-100"><X className="h-4 w-4" /></button>
            </div>
            <div className="flex-1 space-y-3 overflow-auto p-4 text-xs">
              <p className="text-slate-500">Your message is saved with a link to this view ({pathname}) so the administrator can see exactly what you were looking at.</p>
              <div className="flex gap-1">
                <button type="button" onClick={() => setTab("question")} className={`rounded-t px-3 py-1.5 font-semibold ${tab === "question" ? "bg-slate-800 text-white" : "bg-slate-100"}`}>Ask a question</button>
                <button type="button" onClick={() => setTab("idea")} className={`rounded-t px-3 py-1.5 font-semibold ${tab === "idea" ? "bg-slate-800 text-white" : "bg-slate-100"}`}>Suggest an idea</button>
              </div>
              <textarea value={text} onChange={(event) => setText(event.target.value)} rows={4}
                placeholder={tab === "question" ? "What would you like to understand about this view?" : "What should work differently, and why?"}
                className="w-full rounded border px-2 py-1" />
              <div className="flex items-center gap-2">
                <input type="file" accept="image/*" aria-label="Attach a screenshot" onChange={(event) => pickScreenshot(event.target.files?.[0])} className="text-[11px]" />
                {screenshot && <button type="button" onClick={() => setScreenshot("")} className="rounded border px-2 py-0.5 text-[11px]">Remove screenshot</button>}
              </div>
              {screenshot && <img src={screenshot} alt="Attached screenshot preview" className="max-h-32 rounded border" />}
              {error && <p className="text-rose-600">{error}</p>}
              {mine.length > 0 && (
                <div className="rounded border p-2">
                  <p className="mb-1 font-semibold">Your recent questions</p>
                  <ul className="space-y-1.5">
                    {mine.map((item) => (
                      <li key={item.id} className="border-t pt-1.5 first:border-0 first:pt-0">
                        <p className="font-medium">{item.viewLabel}: {item.text}</p>
                        <p className={item.status === "answered" ? "text-emerald-700" : "text-slate-500"}>
                          {item.status === "answered" ? `Answered: ${item.answer ?? ""}` : "Still open."}
                        </p>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
            <div className="flex justify-end border-t px-4 py-2">
              <button type="button" onClick={submit} disabled={busy || !text.trim()}
                className="rounded bg-amber-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-600 disabled:opacity-40">
                {busy ? "Saving..." : tab === "question" ? "Send question" : "Send idea"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export function EduFeedbackPanel({ admin }: { admin: boolean }) {
  const { data, setData } = useCafmStore();
  const { activeSiteId, activePerson } = useSiteContext();
  const { profile } = useActiveUserPermissions();
  const [tab, setTab] = useState<"questions" | "ideas">("questions");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const actorName = profile?.fullName?.trim() || activePerson;
  if (!admin) return <div className="p-6 text-sm text-rose-700">Only site administrators can read educational feedback.</div>;
  const questions = (data.eduQuestions ?? []).slice().reverse();
  const ideas = (data.eduIdeas ?? []).slice().reverse();
  const updateQuestion = (id: string, patch: Partial<EduQuestion>) => setData((current: DemoData): DemoData => ({
    ...current, eduQuestions: (current.eduQuestions ?? []).map((item) => item.id === id ? { ...item, ...patch } : item),
  }));
  const updateIdea = (id: string, patch: Partial<EduIdea>) => setData((current: DemoData): DemoData => ({
    ...current, eduIdeas: (current.eduIdeas ?? []).map((item) => item.id === id ? { ...item, ...patch } : item),
  }));
  const removeItem = (kind: "question" | "idea", id: string) => {
    if (!window.confirm("Remove this entry permanently?")) return;
    setData((current: DemoData): DemoData => kind === "question"
      ? { ...current, eduQuestions: (current.eduQuestions ?? []).filter((item) => item.id !== id) }
      : { ...current, eduIdeas: (current.eduIdeas ?? []).filter((item) => item.id !== id) });
  };
  const row = (date: string) => new Date(date).toLocaleString();
  return (
    <div className="space-y-3 p-4 text-sm">
      <div className="flex gap-1 border-b pb-1">
        <button type="button" onClick={() => setTab("questions")} className={`rounded-t px-3 py-1.5 text-xs font-semibold ${tab === "questions" ? "bg-slate-800 text-white" : "bg-slate-100"}`}>
          Questions ({questions.length})
        </button>
        <button type="button" onClick={() => setTab("ideas")} className={`rounded-t px-3 py-1.5 text-xs font-semibold ${tab === "ideas" ? "bg-slate-800 text-white" : "bg-slate-100"}`}>
          Ideas ({ideas.length})
        </button>
      </div>
      {tab === "questions" && (questions.length === 0
        ? <p className="text-xs text-slate-500">No questions yet. Users ask them from any view with the Ask / Suggest button in educational mode.</p>
        : <ul className="space-y-2">
          {questions.map((item) => (
            <li key={item.id} className="rounded-lg border bg-white p-3">
              <div className="mb-1 flex items-center justify-between text-xs">
                <span className="font-semibold">{item.actorName} on <a className="text-blue-700 underline" href={item.route}>{item.viewLabel}</a></span>
                <span className="text-slate-500">{row(item.createdAt)}</span>
              </div>
              <p className="mb-1">{item.text}</p>
              {item.screenshotDataUrl && (
                <a href={item.screenshotDataUrl} target="_blank" rel="noreferrer"><img src={item.screenshotDataUrl} alt="Screenshot" className="max-h-28 rounded border" /></a>
              )}
              {item.status === "answered"
                ? <p className="mt-2 rounded border border-emerald-300 bg-emerald-50 p-2 text-emerald-800">Answered by {item.answeredBy} on {row(item.answeredAt ?? item.createdAt)}: {item.answer}</p>
                : <div className="mt-2 space-y-1">
                    <textarea value={answers[item.id] ?? ""} onChange={(event) => setAnswers((prev) => ({ ...prev, [item.id]: event.target.value }))} rows={2} placeholder="Write an answer for the asker" className="w-full rounded border px-2 py-1" />
                    <div className="flex gap-2">
                      <button type="button" disabled={!(answers[item.id] ?? "").trim()} onClick={() => updateQuestion(item.id, { status: "answered", answeredBy: actorName, answeredAt: new Date().toISOString(), answer: (answers[item.id] ?? "").trim() })}
                        className="rounded bg-emerald-600 px-2 py-1 text-xs font-semibold text-white disabled:opacity-40">Mark answered</button>
                      <button type="button" onClick={() => removeItem("question", item.id)} className="rounded border px-2 py-1 text-xs">Remove</button>
                    </div>
                  </div>}
            </li>
          ))}
        </ul>)}
      {tab === "ideas" && (ideas.length === 0
        ? <p className="text-xs text-slate-500">No ideas yet. Users suggest them from any view with the Ask / Suggest button in educational mode.</p>
        : <ul className="space-y-2">
          {ideas.map((item) => (
            <li key={item.id} className="rounded-lg border bg-white p-3">
              <div className="mb-1 flex items-center justify-between text-xs">
                <span className="font-semibold">{item.actorName} on <a className="text-blue-700 underline" href={item.route}>{item.viewLabel}</a></span>
                <span className="text-slate-500">{row(item.createdAt)}</span>
              </div>
              <p className="mb-1">{item.text}</p>
              {item.screenshotDataUrl && (
                <a href={item.screenshotDataUrl} target="_blank" rel="noreferrer"><img src={item.screenshotDataUrl} alt="Screenshot" className="max-h-28 rounded border" /></a>
              )}
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <select value={item.status} onChange={(event) => updateIdea(item.id, { status: event.target.value as EduIdea["status"], decidedBy: actorName, decidedAt: new Date().toISOString() })}
                  className="rounded border px-1 py-0.5 text-xs" aria-label="Idea status">
                  <option value="new">New</option>
                  <option value="accepted">Accepted</option>
                  <option value="implemented">Implemented</option>
                  <option value="declined">Declined</option>
                </select>
                {item.note && <span className="text-xs text-slate-500">{item.note}</span>}
                <button type="button" onClick={() => removeItem("idea", item.id)} className="rounded border px-2 py-1 text-xs">Remove</button>
              </div>
            </li>
          ))}
        </ul>)}
      <p className="text-[11px] text-slate-400">Feedback is stored per site ({activeSiteId}), capped at the latest 20 entries per list; screenshots older than two weeks are removed automatically to keep the state small.</p>
    </div>
  );
}
