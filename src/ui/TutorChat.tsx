import { useEffect, useId, useRef, useState } from 'react';
import { t } from '../i18n/index.ts';
import type { Lang } from '../content/types.ts';

// The model sometimes answers with Markdown; show it as plain text (React escapes it, nothing is rendered as HTML).
export const plain = (s: string): string => s.replace(/\*\*(.+?)\*\*/gs, '$1').replace(/__(.+?)__/gs, '$1').replace(/`+/g, '').replace(/^#{1,6}\s+/gm, '').replace(/^[ \t]*[*-][ \t]+/gm, '• ').trim();

// Explains ideas only. It never sees the learner's answer, never grades, and nothing is stored: the
// question is sent to /api/tutor (Workers AI, free daily quota) and the reply lives in this component only.
const MAX = 1000;
type Phase = 'idle' | 'loading' | 'done' | 'rate' | 'unavailable' | 'network' | 'invalid';

export function TutorChat({ lessonId, lang }: { lessonId: string; lang: Lang }) {
  const id = useId();
  const [q, setQ] = useState('');
  const [phase, setPhase] = useState<Phase>('idle');
  const [reply, setReply] = useState('');
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => { setQ(''); setReply(''); setPhase('idle'); }, [lessonId]);

  async function ask() {
    const question = q.trim();
    if (!question || phase === 'loading') return;
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    setPhase('loading');
    setReply('');
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, 45000);
    try {
      const r = await fetch('/api/tutor', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ lessonId, question, lang }),
        signal: ctl.signal,
      });
      if (r.status === 429) return setPhase('rate');
      if (r.status === 400) return setPhase('invalid');
      if (!r.ok) return setPhase('unavailable');
      const data = (await r.json()) as { reply?: string };
      if (!data.reply) return setPhase('unavailable');
      setReply(plain(data.reply));
      setPhase('done');
    } catch {
      if (timedOut || !ctl.signal.aborted) setPhase('network'); // aborted by a newer question or unmount: stay quiet
    } finally {
      clearTimeout(timer);
    }
  }

  const note = phase === 'rate' ? t('tutor.rate') : phase === 'unavailable' ? t('tutor.unavailable') : phase === 'network' ? t('tutor.network') : phase === 'invalid' ? t('tutor.invalid') : '';
  return (
    <section className="card subtle tutor" aria-labelledby={id + 'h'}>
      <h2 id={id + 'h'}>{t('tutor.title')}</h2>
      <p className="small muted">{t('tutor.hint')}</p>
      <div className="field">
        <label htmlFor={id}>{t('tutor.label')}</label>
        <textarea id={id} rows={3} maxLength={MAX} value={q} placeholder={t('tutor.placeholder')} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="row">
        <button className="primary" disabled={!q.trim() || phase === 'loading'} onClick={ask}>{phase === 'loading' ? t('tutor.loading') : t('tutor.ask')}</button>
        <span className="small muted">{q.length}/{MAX}</span>
      </div>
      <div aria-live="polite" className="tutor-out">
        {reply && <div className="tutor-reply"><span className="eyebrow">{t('tutor.reply')}</span><p style={{ whiteSpace: 'pre-wrap' }}>{reply}</p><p className="small muted">{t('tutor.disclaimer')}</p></div>}
        {note && <p className="tutor-note" role="status">{note}</p>}
      </div>
    </section>
  );
}
