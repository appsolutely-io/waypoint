// The transcript blocks that hold form state or structured values (form
// fill values, table, diff, form, choice and plan): a lazy chunk, loaded
// when the first one is shown.
import { useId, useState } from "react";
import type {
  Block as BlockType,
  BlockFormFill,
  CardAnswer,
  PlanState,
} from "../protocol/generated";
import {
  blockEnglish,
  blockSimplifiedChinese,
  type BlockMessageKey,
} from "./block-messages";
import { addMessages, type FormatMessage } from "./i18n";
import { isSafeUrl } from "./urls";
import { stepName } from "./step-name";
import { Value } from "./value";
import { Submit } from "./submit";
import { Part } from "./ui-parts";
import { context } from "./provider-context";
import { type PlanDiagramProps, type WidgetProps } from "./ui";

addMessages(blockEnglish, blockSimplifiedChinese);
// Whether a field or answer holds something: text other than spaces, or a
// non-empty choice.
const answered = (value: unknown) =>
  Array.isArray(value) ? value.length > 0 : String(value ?? "").trim() !== "";
const UNDO: Record<string, BlockMessageKey> = {
  "compare-and-set": "chat.block.undoCompareAndSet",
  "archive-created": "chat.block.undoArchiveCreated",
};
const ok = (status: number) => status >= 200 && status < 300;
const stateLabel = (t: FormatMessage, state: PlanState) =>
  t("chat.block.status", {
    status: t(`chat.block.state.${state}` as BlockMessageKey),
  });
/** The steps of a plan record, each with its facts in labelled words. */
export function PlanSteps({
  record,
  slots,
  view,
  changesShown,
}: PlanDiagramProps) {
  const { format: t, extraUrlSchemes, planLabels } = context();
  if (record.plan.kind !== "immediate")
    return <p data-wp-owned="">{stateLabel(t, record.state)}</p>;
  return (
    <ol data-wp-owned="">
      {record.plan.steps.map((step, index) => {
        const outcome = record.outcomes.find((each) => each.stepId === step.id);
        const undo = step.undo.startsWith("inverse:")
          ? "chat.block.undoInverse"
          : UNDO[step.undo];
        return (
          <Part
            key={step.id}
            name="planNode"
            slots={slots}
            data={view ? { view } : undefined}
          >
            <li data-wp-owned="">
              <Part
                name="stepRow"
                slots={slots}
                data={{
                  step: {
                    id: step.id,
                    operation: step.operation,
                    resource: step.resource,
                    view: step.view,
                    tier: step.tier,
                    undo: step.undo,
                    stepUp: step.stepUp,
                  },
                }}
              >
                <strong data-wp-owned="">
                  {stepName(t, planLabels, {
                    index: index + 1,
                    resource: step.resource,
                  })}
                </strong>
                {changesShown ? null : (
                  <dl data-wp-owned="">
                    {step.fields.map((field, at) => (
                      <div key={field} data-wp-owned="">
                        <dt data-wp-owned="">
                          {planLabels?.field?.(step.resource, field) ||
                            t("chat.fieldName", { index: at + 1 })}
                        </dt>
                        <dd dir="ltr" data-wp-owned="">
                          <bdi data-wp-owned="">
                            <Value
                              value={
                                (
                                  step.before as
                                    Record<string, unknown> | undefined
                                )?.[field]
                              }
                              t={t}
                            />
                          </bdi>{" "}
                          <span aria-hidden="true" data-wp-owned="">
                            →
                          </span>
                          <span className="wp-sr-only" data-wp-owned="">
                            {t("chat.changesTo")}
                          </span>{" "}
                          <bdi data-wp-owned="">
                            <Value
                              value={
                                (
                                  step.after as
                                    Record<string, unknown> | undefined
                                )?.[field]
                              }
                              t={t}
                            />
                          </bdi>
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}
                <ul className="wp-step-facts" data-wp-owned="">
                  <li data-wp-owned="">
                    {t(
                      step.tier === "sensitive"
                        ? "chat.block.tierSensitive"
                        : "chat.block.tierLow",
                    )}
                  </li>
                  {step.undo === "none" ? (
                    <li data-wp-owned="">
                      <strong data-wp-owned="">{t("chat.irreversible")}</strong>
                    </li>
                  ) : undo ? (
                    <li data-wp-owned="">{t(undo)}</li>
                  ) : null}
                  {step.stepUp ? (
                    <li data-wp-owned="">{t("chat.verify")}</li>
                  ) : null}
                  {/* A failed step stands out from the done ones: its
                      status in the danger tone and in bold, so colour is
                      not the only cue, with why it failed in the host's
                      words and whether it can be tried again. */}
                  {outcome && !ok(outcome.status) ? (
                    <li data-tone="danger" data-wp-owned="">
                      <strong data-wp-owned="">
                        {t("chat.block.status", {
                          status: t("chat.block.outcomeFailed"),
                        })}
                      </strong>
                    </li>
                  ) : (
                    <li data-wp-owned="">
                      {outcome
                        ? t("chat.block.status", {
                            status: t("chat.block.outcomeDone"),
                          })
                        : stateLabel(t, record.state)}
                    </li>
                  )}
                  {outcome?.reason && !ok(outcome.status) ? (
                    <li data-tone="danger" data-wp-owned="">
                      {outcome.reason}
                    </li>
                  ) : null}
                  {outcome?.retryable !== undefined && !ok(outcome.status) ? (
                    <li data-wp-owned="">
                      {t(
                        outcome.retryable
                          ? "chat.block.retryable"
                          : "chat.block.notRetryable",
                      )}
                    </li>
                  ) : null}
                  {isSafeUrl(step.view, extraUrlSchemes) ? (
                    <li data-wp-owned="">
                      <a href={step.view} data-wp-owned="">
                        {t("chat.view")}
                      </a>
                    </li>
                  ) : null}
                </ul>
              </Part>
            </li>
          </Part>
        );
      })}
    </ol>
  );
}
// Submit, unavailable while the answer is incomplete but still focusable,
// with the reason said beside it.

// The label of the action a card's `answer` names, found in the card.
const answerLabel = (
  block: BlockType,
  answer: CardAnswer,
): string | undefined =>
  block.id === answer.blockId
    ? (
        block.body as { actions?: { id: string; label: string }[] }
      )?.actions?.find(
        (action) => "actionId" in answer && action.id === answer.actionId,
      )?.label
    : ((block.body as { blocks?: BlockType[] })?.blocks ?? [])
        .map((child) => answerLabel(child, answer))
        .find(Boolean);
// An answered card names the answer the host applied, when the host says
// which one and it is on the card.
export function Answered({ block }: { block: BlockType }) {
  const { format: t } = context();
  const label = block.answer && answerLabel(block, block.answer);
  return (
    <p data-wp-owned="">
      {label
        ? t("chat.block.answeredWith", { answer: label })
        : t("chat.block.answered")}
    </p>
  );
}
export default function Block({ block, onReply, disabled }: WidgetProps) {
  const radioName = useId();
  const { format: t, primitives: ui } = context();
  const body = block.body as Record<string, unknown>;
  // A form starts from what the host already knows.
  const [values, setValues] = useState<Record<string, unknown>>(() =>
    block.type === "form"
      ? Object.fromEntries(
          ((body?.fields as { name: string; value?: string }[]) ?? [])
            .filter((field) => typeof field.value === "string")
            .map((field) => [field.name, field.value]),
        )
      : {},
  );
  switch (block.type) {
    case "form.fill": {
      const fill = block as BlockFormFill;
      const entries = fill.body?.values;
      if (
        !entries ||
        typeof entries !== "object" ||
        Array.isArray(entries) ||
        Object.values(entries).some(
          (entry) => !entry || typeof entry !== "object",
        )
      )
        return <p data-wp-owned="">{block.fallback}</p>;
      return (
        <dl data-wp-owned="">
          {Object.entries(entries).map(([name, entry]) => (
            <div key={name} data-wp-owned="">
              <dt data-wp-owned="">
                {typeof entry.label === "string" ? entry.label : name}
              </dt>
              <dd data-wp-owned="">
                <p data-wp-owned="">
                  {typeof entry.value === "string"
                    ? entry.value
                    : JSON.stringify(entry.value)}
                </p>
                <p data-wp-owned="">
                  {t(
                    entry.validation?.status === "valid"
                      ? "form.valid"
                      : "form.invalid",
                  )}
                </p>
                {entry.validation?.messages?.map((message, i) => (
                  <p key={i} data-wp-owned="">
                    {message}
                  </p>
                ))}
                {entry.validation?.guidance && (
                  <p data-wp-owned="">{entry.validation.guidance}</p>
                )}
              </dd>
            </div>
          ))}
        </dl>
      );
    }
    case "table":
      return (
        <div
          data-scroll-region=""
          tabIndex={0}
          role="region"
          aria-label={t("chat.scrollRegion")}
          data-wp-owned=""
        >
          <table data-wp-owned="">
            <thead data-wp-owned="">
              <tr data-wp-owned="">
                {((body.columns as string[]) ?? []).map((column, index) => (
                  <th key={index} data-wp-owned="">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody data-wp-owned="">
              {((body.rows as unknown[][]) ?? []).map((row, index) => (
                <tr key={index} data-wp-owned="">
                  {row.map((value, i) => (
                    <td key={i} data-wp-owned="">
                      {String(value)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "diff":
      return (
        <dl data-wp-owned="">
          <dt data-wp-owned="">{t("chat.before")}</dt>
          <dd data-wp-owned="">
            <Value value={body.before} t={t} />
          </dd>
          <dt data-wp-owned="">{t("chat.after")}</dt>
          <dd data-wp-owned="">
            <Value value={body.after} t={t} />
          </dd>
        </dl>
      );
    case "form": {
      const fields =
        (body.fields as {
          name: string;
          label: string;
          required?: boolean;
        }[]) ?? [];
      // One rule for the button and for Enter (implicit submission).
      const missing = fields.some(
        (field) => field.required && !answered(values[field.name]),
      );
      const send = () => {
        if (!disabled && !missing)
          onReply({ kind: "form", blockId: block.id, values });
      };
      return (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
          data-wp-owned=""
        >
          {fields.map((field) => (
            <ui.input
              key={field.name}
              label={
                field.required
                  ? t("chat.block.required", { label: field.label })
                  : field.label
              }
              required={field.required}
              value={String(values[field.name] ?? "")}
              disabled={disabled}
              onChange={(value) =>
                setValues({ ...values, [field.name]: value })
              }
            />
          ))}
          <Submit
            disabled={disabled}
            blocked={missing}
            reason={t("chat.block.requiredMissing")}
            onPress={send}
          />
        </form>
      );
    }
    case "choice": {
      // The protocol's choice has no question field: its fallback text is
      // the question, so it names the group.
      const empty = !answered(values.answer);
      const send = () => {
        if (!disabled && !empty)
          onReply({ kind: "form", blockId: block.id, values });
      };
      return (
        <fieldset disabled={disabled} data-wp-owned="">
          {body.mode === "text" ? (
            <ui.input
              label={block.fallback}
              value={String(values.answer ?? "")}
              onChange={(answer) => setValues({ answer })}
            />
          ) : (
            <>
              <legend data-wp-owned="">{block.fallback}</legend>
              <div data-wp-owned="">
                {((body.options as string[]) ?? []).map((option) => (
                  <label key={option} data-wp-owned="">
                    <input
                      type={body.mode === "multi" ? "checkbox" : "radio"}
                      name={radioName}
                      disabled={disabled}
                      checked={
                        body.mode === "multi"
                          ? ((values.answer as string[]) ?? []).includes(option)
                          : values.answer === option
                      }
                      onChange={(e) =>
                        setValues({
                          answer:
                            body.mode === "multi"
                              ? e.target.checked
                                ? [
                                    ...((values.answer as string[]) ?? []),
                                    option,
                                  ]
                                : ((values.answer as string[]) ?? []).filter(
                                    (v) => v !== option,
                                  )
                              : option,
                        })
                      }
                      data-wp-owned=""
                    />
                    {option}
                  </label>
                ))}
              </div>
            </>
          )}
          <Submit
            disabled={disabled}
            blocked={empty}
            reason={t("chat.block.answerMissing")}
            onPress={send}
          />
        </fieldset>
      );
    }
    case "plan":
      // The plan itself is shown with the conversation; the block says
      // what it is in its own words.
      return <p data-wp-owned="">{block.fallback}</p>;
    default:
      return <p data-wp-owned="">{block.fallback}</p>;
  }
}
