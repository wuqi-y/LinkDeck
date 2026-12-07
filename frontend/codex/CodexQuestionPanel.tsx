import { useEffect, useState } from 'react';
import type { CodexRequest } from '../../shared/codex.ts';
import { Icon } from '../components/Icon.tsx';

export function CodexQuestionPanel({
  request,
  disabled,
  reply,
}: {
  request: CodexRequest;
  disabled: boolean;
  reply(args: Record<string, unknown>): Promise<boolean>;
}) {
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [custom, setCustom] = useState<Record<string, string>>({});

  useEffect(() => {
    setStep(0);
    setAnswers({});
    setCustom({});
  }, [request.id]);

  if (request.kind === 'approval') {
    const names: Record<string, string> = { accept: '允许这一次', decline: '拒绝', cancel: '取消本次执行' };
    return (
      <article className="cx-question-panel cx-approval-panel" aria-label={request.title}>
        <div className="cx-q-head">
          <h3 className="cx-q-title">{request.title}</h3>
        </div>
        {request.details && <pre className="cx-q-details">{request.details}</pre>}
        <div className="cx-request-actions">
          {request.decisions.map(decision => (
            <button key={decision} type="button" disabled={disabled} onClick={() => void reply({ id: request.id, decision })}>
              {names[decision] || decision}
            </button>
          ))}
        </div>
      </article>
    );
  }

  const questions = request.questions;
  const total = questions.length;
  const current = questions[Math.min(step, Math.max(0, total - 1))];
  if (!current) return null;

  const currentCustom = custom[current.id] ?? '';
  const mergedFor = (nextAnswers: Record<string, string>, nextCustom: Record<string, string>) => {
    const out: Record<string, string> = {};
    for (const q of questions) {
      const val = (nextCustom[q.id]?.trim() ? nextCustom[q.id].trim() : nextAnswers[q.id] || '').trim();
      if (val) out[q.id] = val;
    }
    return out;
  };
  const allAnswered = (nextAnswers: Record<string, string>, nextCustom: Record<string, string>) => {
    const out = mergedFor(nextAnswers, nextCustom);
    return questions.every(q => Boolean(out[q.id]));
  };

  const chooseOption = (label: string) => {
    if (disabled) return;
    const nextAnswers = { ...answers, [current.id]: label };
    const nextCustom = { ...custom, [current.id]: '' };
    setAnswers(nextAnswers);
    setCustom(nextCustom);
    if (step + 1 < total) {
      setStep(step + 1);
      return;
    }
    if (allAnswered(nextAnswers, nextCustom)) {
      void reply({ id: request.id, answers: mergedFor(nextAnswers, nextCustom) });
    }
  };

  const submitForm = (event: React.FormEvent) => {
    event.preventDefault();
    if (disabled) return;
    if (currentCustom.trim() && step + 1 < total && !allAnswered(answers, custom)) {
      setStep(step + 1);
      return;
    }
    const merged = mergedFor(answers, custom);
    if (questions.every(q => Boolean(merged[q.id]))) {
      void reply({ id: request.id, answers: merged });
    }
  };

  const hasCurrentCustom = Boolean(currentCustom.trim());
  const readyToSubmit = allAnswered(answers, custom);

  return (
    <section className="cx-question-panel" aria-label={request.title || 'Codex 提问'}>
      <header className="cx-q-head">
        <h3 className="cx-q-title">{current.question}</h3>
        <div className="cx-q-head-controls">
          {total > 1 && (
            <div className="cx-q-pager" role="group" aria-label="切换问题">
              <button
                type="button"
                className="icon-button cx-q-nav"
                aria-label="上一题"
                disabled={disabled || step === 0}
                onClick={() => setStep(s => Math.max(0, s - 1))}
              >
                <Icon name="chevron" size={14} className="cx-q-prev-icon" />
              </button>
              <span className="cx-q-count">{step + 1} of {total}</span>
              <button
                type="button"
                className="icon-button cx-q-nav"
                aria-label="下一题"
                disabled={disabled || step >= total - 1}
                onClick={() => setStep(s => Math.min(total - 1, s + 1))}
              >
                <Icon name="chevron" size={14} />
              </button>
            </div>
          )}
          <button
            type="button"
            className="icon-button cx-q-dismiss"
            aria-label="跳过全部问题"
            title="跳过"
            disabled={disabled}
            onClick={() => void reply({ id: request.id, skip: true })}
          >
            <Icon name="close" size={15} />
          </button>
        </div>
      </header>

      {current.options.length > 0 && (
        <div className="cx-q-options" role="listbox" aria-label={current.header || current.question}>
          {current.options.map((option, idx) => {
            const selected = !hasCurrentCustom && answers[current.id] === option.label;
            return (
              <button
                key={option.label}
                type="button"
                className={`cx-q-option${selected ? ' selected' : ''}`}
                aria-selected={selected}
                disabled={disabled}
                onClick={() => chooseOption(option.label)}
              >
                <span className="cx-q-num" aria-hidden="true">{idx + 1}</span>
                <span className="cx-q-opt-body">
                  <span className="cx-q-opt-label">{option.label}</span>
                  {option.description && <span className="cx-q-opt-desc">{option.description}</span>}
                </span>
                <span className="cx-q-arrow" aria-hidden="true">→</span>
              </button>
            );
          })}
        </div>
      )}

      <form className="cx-q-custom" onSubmit={submitForm}>
        <Icon name="pencil" size={14} className="cx-q-custom-icon" />
        <input
          type={current.secret ? 'password' : 'text'}
          aria-label={current.question}
          placeholder="否，并告诉 Codex 应该如何做得不同"
          value={currentCustom}
          disabled={disabled}
          onChange={e => {
            const val = e.target.value;
            setCustom(prev => ({ ...prev, [current.id]: val }));
          }}
        />
        {readyToSubmit || (hasCurrentCustom && step + 1 < total) ? (
          <button type="submit" className="cx-q-submit" disabled={disabled}>
            {step + 1 < total && !readyToSubmit ? '下一题' : '提交'}
          </button>
        ) : (
          <button
            type="button"
            className="cx-q-skip"
            disabled={disabled}
            onClick={() => void reply({ id: request.id, skip: true })}
          >
            跳过
          </button>
        )}
      </form>
    </section>
  );
}

export function PlanImplementPanel({
  disabled,
  onImplement,
  onRevise,
  onDismiss,
}: {
  disabled: boolean;
  onImplement(): void;
  onRevise(feedback: string): void;
  onDismiss(): void;
}) {
  const [feedback, setFeedback] = useState('');
  return (
    <section className="cx-question-panel cx-plan-confirm" aria-label="实施此计划">
      <header className="cx-q-head">
        <h3 className="cx-q-title">实施此计划?</h3>
        <button type="button" className="icon-button cx-q-dismiss" aria-label="关闭计划确认" title="跳过" disabled={disabled} onClick={onDismiss}>
          <Icon name="close" size={15} />
        </button>
      </header>
      <div className="cx-q-options">
        <button type="button" className="cx-q-option cx-plan-implement-opt" disabled={disabled} onClick={onImplement}>
          <span className="cx-q-num cx-q-dot" aria-hidden="true">•</span>
          <span className="cx-q-opt-body">
            <span className="cx-q-opt-label">是，实施此计划</span>
          </span>
          <span className="cx-q-arrow" aria-hidden="true">→</span>
        </button>
      </div>
      <form
        className="cx-q-custom"
        onSubmit={e => {
          e.preventDefault();
          if (!disabled && feedback.trim()) {
            const text = feedback.trim();
            setFeedback('');
            onRevise(text);
          }
        }}
      >
        <Icon name="pencil" size={14} className="cx-q-custom-icon" />
        <input
          type="text"
          aria-label="修改计划建议"
          placeholder="否，并告诉 Codex 应该如何修改计划"
          value={feedback}
          disabled={disabled}
          onChange={e => setFeedback(e.target.value)}
        />
        {feedback.trim() ? (
          <button type="submit" className="cx-q-submit" disabled={disabled}>
            发送
          </button>
        ) : (
          <button type="button" className="cx-q-skip" disabled={disabled} onClick={onDismiss}>
            跳过
          </button>
        )}
      </form>
    </section>
  );
}
