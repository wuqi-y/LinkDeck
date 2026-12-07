import { useEffect, useState } from 'react';
import type { AskQuestionEntry } from '../../shared/conversation.ts';

export function AgyQuestionPanel({
  stepIndex,
  questions,
  disabled,
  onSubmit,
}: {
  stepIndex: number;
  questions: AskQuestionEntry[];
  disabled: boolean;
  onSubmit(responses: AskQuestionEntry[], cancelled?: boolean): Promise<boolean>;
}) {
  const [selected, setSelected] = useState<Record<number, string[]>>({});
  const [writeIns, setWriteIns] = useState<Record<number, string>>({});

  const sig = `${stepIndex}:${questions.map(q => q.question).join('|')}`;
  useEffect(() => {
    setSelected({});
    setWriteIns({});
  }, [sig]);

  const toggleOption = (qIdx: number, optId: string, multi: boolean) => {
    setSelected(prev => {
      const current = prev[qIdx] || [];
      if (multi) {
        return { ...prev, [qIdx]: current.includes(optId) ? current.filter(id => id !== optId) : [...current, optId] };
      }
      return { ...prev, [qIdx]: [optId] };
    });
  };

  const buildResponses = (skipped = false): AskQuestionEntry[] =>
    questions.map((q, idx) => {
      const ids = selected[idx] || [];
      const text = (writeIns[idx] || '').trim();
      return {
        question: q.question,
        options: q.options,
        ...(q.isMultiSelect && { isMultiSelect: true }),
        ...(skipped
          ? { skipped: true }
          : {
            ...(ids.length && { selectedOptionIds: ids }),
            ...(text && { writeInResponse: text }),
          }),
      };
    });

  const canSubmit = questions.every((q, idx) => {
    const ids = selected[idx] || [];
    const text = (writeIns[idx] || '').trim();
    return ids.length > 0 || text.length > 0 || q.options.length === 0 && text.length > 0;
  });

  return (
    <section className="agy-question-panel" aria-label={`需要回答 ${questions.length} 个问题`}>
      <header className="agy-q-head">
        <strong>需要你确认（{questions.length} 个问题）</strong>
        <button
          type="button"
          className="agy-q-cancel"
          disabled={disabled}
          onClick={() => void onSubmit(buildResponses(true), true)}
        >
          跳过
        </button>
      </header>
      <div className="agy-q-body">
        {questions.map((q, idx) => {
          const picks = selected[idx] || [];
          return (
            <div key={idx} className="agy-q-block">
              <p className="agy-q-title">{questions.length > 1 ? `${idx + 1}. ` : ''}{q.question}</p>
              {q.options.length > 0 && (
                <div className="agy-q-options" role={q.isMultiSelect ? 'group' : 'radiogroup'} aria-label={q.question}>
                  {q.options.map(opt => {
                    const active = picks.includes(opt.id);
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        className={`agy-q-option${active ? ' selected' : ''}`}
                        aria-pressed={active}
                        disabled={disabled}
                        onClick={() => toggleOption(idx, opt.id, Boolean(q.isMultiSelect))}
                      >
                        <span className={`agy-q-check${q.isMultiSelect ? ' multi' : ''}`} aria-hidden="true">
                          {active ? '✓' : ''}
                        </span>
                        <span className="agy-q-opt-text">{opt.text}</span>
                      </button>
                    );
                  })}
                </div>
              )}
              <input
                type="text"
                className="agy-q-input"
                aria-label={`${q.question} 补充说明`}
                placeholder={q.options.length ? '或输入自定义回答…' : '输入你的回答…'}
                value={writeIns[idx] || ''}
                disabled={disabled}
                onChange={e => {
                  const val = e.target.value;
                  setWriteIns(prev => ({ ...prev, [idx]: val }));
                }}
              />
            </div>
          );
        })}
      </div>
      <div className="agy-q-foot">
        <button
          type="button"
          className="agy-q-submit"
          disabled={disabled || !canSubmit}
          onClick={() => void onSubmit(buildResponses(false), false)}
        >
          提交回答
        </button>
      </div>
    </section>
  );
}
