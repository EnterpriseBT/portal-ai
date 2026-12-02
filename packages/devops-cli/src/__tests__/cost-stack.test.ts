/**
 * The account-level cost alerting stack (#1160): `infra/cloudformation/
 * cost.yml`, applied once by an admin as `portalai-cost`.
 *
 * Its failure mode is silence: a budget or anomaly alert that can't publish
 * to its topic, or an address nobody confirmed, sends nothing and looks
 * fine. November's spike went unnoticed exactly that way. So these pin the
 * wiring: who may publish, what fires, and that the address is never
 * committed (this repo is public).
 */
import { describe, it, expect } from "@jest/globals";
import fs from "node:fs";
import path from "node:path";

import { parseDocument } from "yaml";

function repoRoot(): string {
  let dir = process.cwd();
  for (let i = 0; i < 10; i++) {
    if (fs.existsSync(path.join(dir, "infra/cloudformation/backend.yml")))
      return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error("repo root not found from " + process.cwd());
}

const ROOT = repoRoot();

interface Resource {
  Type: string;
  DependsOn?: string | string[];
  Properties: Record<string, unknown>;
}
interface CostTemplate {
  Parameters: Record<string, { Type: string; Default?: unknown }>;
  Resources: Record<string, Resource>;
}

/** CloudFormation's short tags parse to their plain values (`!Ref X` → "X"). */
function loadCost(): CostTemplate {
  const doc = parseDocument(
    fs.readFileSync(path.join(ROOT, "infra/cloudformation/cost.yml"), "utf8"),
    { logLevel: "silent" }
  );
  expect(doc.errors).toHaveLength(0);
  return doc.toJS({ maxAliasCount: -1 }) as CostTemplate;
}

function ofType(type: string): [string, Resource][] {
  return Object.entries(loadCost().Resources).filter(
    ([, r]) => r.Type === type
  );
}

function only(type: string): [string, Resource] {
  const found = ofType(type);
  expect(found).toHaveLength(1);
  return found[0];
}

function dependsOn(r: Resource): string[] {
  return r.DependsOn === undefined ? [] : [r.DependsOn].flat();
}

describe("cost alerting stack (#1160)", () => {
  it("takes the alert address as a parameter with no default", () => {
    const email = loadCost().Parameters.AlertEmail;
    expect(email.Type).toBe("String");
    expect(email).not.toHaveProperty("Default");
  });

  it("never commits the alert address: no address in the template, and no workflow deploys it", () => {
    // A real address, not a pattern: AllowedPattern holds `@` too.
    const address = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/;
    const template = fs.readFileSync(
      path.join(ROOT, "infra/cloudformation/cost.yml"),
      "utf8"
    );
    expect(address.exec(template)?.[0] ?? null).toBeNull();

    // An admin applies it with the address typed at deploy time; a workflow
    // that deployed it would need the address in CI.
    const dir = path.join(ROOT, ".github/workflows");
    for (const file of fs.readdirSync(dir)) {
      const body = fs.readFileSync(path.join(dir, file), "utf8");
      expect([file, /cost\.yml|AlertEmail/.test(body)]).toEqual([file, false]);
    }
  });

  it("budgets account-wide cost monthly, defaulting to $400", () => {
    const [, budget] = only("AWS::Budgets::Budget");
    const b = budget.Properties.Budget as Record<string, unknown>;
    expect(b.BudgetType).toBe("COST");
    expect(b.TimeUnit).toBe("MONTHLY");
    expect(b.BudgetLimit).toEqual({ Amount: "MonthlyBudgetUsd", Unit: "USD" });
    expect(b).not.toHaveProperty("CostFilters");
    expect(b).not.toHaveProperty("FilterExpression");
    expect(loadCost().Parameters.MonthlyBudgetUsd.Default).toBe(400);
  });

  it("alerts at 80% and 100% of actual spend and 100% of forecast, to the topic", () => {
    const [, budget] = only("AWS::Budgets::Budget");
    const [topicName] = only("AWS::SNS::Topic");
    const notifications = budget.Properties
      .NotificationsWithSubscribers as Array<{
      Notification: Record<string, unknown>;
      Subscribers: Array<{ SubscriptionType: string; Address: string }>;
    }>;
    expect(
      notifications.map((n) => [
        n.Notification.NotificationType,
        n.Notification.Threshold,
      ])
    ).toEqual([
      ["ACTUAL", 80],
      ["ACTUAL", 100],
      ["FORECASTED", 100],
    ]);
    for (const n of notifications) {
      expect(n.Notification.ComparisonOperator).toBe("GREATER_THAN");
      expect(n.Notification.ThresholdType).toBe("PERCENTAGE");
      expect(n.Subscribers).toEqual([
        { SubscriptionType: "SNS", Address: topicName },
      ]);
    }
  });

  it("lets only the two AWS billing services publish, from this account", () => {
    const [, policy] = only("AWS::SNS::TopicPolicy");
    const statements = (
      policy.Properties.PolicyDocument as {
        Statement: Array<Record<string, unknown>>;
      }
    ).Statement;
    expect(
      statements.map((s) => (s.Principal as { Service: string }).Service).sort()
    ).toEqual(["budgets.amazonaws.com", "costalerts.amazonaws.com"]);
    for (const s of statements) {
      expect(s.Effect).toBe("Allow");
      expect(s.Action).toBe("sns:Publish");
      expect(s.Condition).toEqual({
        StringEquals: { "aws:SourceAccount": "AWS::AccountId" },
      });
    }
  });

  it("leaves the topic unencrypted by an AWS-managed key, which the billing services can't use", () => {
    const [, topic] = only("AWS::SNS::Topic");
    expect(topic.Properties).not.toHaveProperty("KmsMasterKeyId");
  });

  it("watches every service for anomalies", () => {
    const [, monitor] = only("AWS::CE::AnomalyMonitor");
    expect(monitor.Properties.MonitorType).toBe("DIMENSIONAL");
    expect(monitor.Properties.MonitorDimension).toBe("SERVICE");
  });

  it("sends anomalies to the topic immediately, over $20 or 40% by default", () => {
    const [monitorName] = only("AWS::CE::AnomalyMonitor");
    const [topicName] = only("AWS::SNS::Topic");
    const [, sub] = only("AWS::CE::AnomalySubscription");
    expect(sub.Properties.Frequency).toBe("IMMEDIATE");
    expect(sub.Properties.MonitorArnList).toEqual([monitorName]);
    expect(sub.Properties.Subscribers).toEqual([
      { Type: "SNS", Address: topicName },
    ]);

    const expr = JSON.parse(sub.Properties.ThresholdExpression as string) as {
      Or: Array<{
        Dimensions: { Key: string; Values: string[]; MatchOptions: string[] };
      }>;
    };
    expect(
      expr.Or.map((d) => [
        d.Dimensions.Key,
        d.Dimensions.Values,
        d.Dimensions.MatchOptions,
      ])
    ).toEqual([
      [
        "ANOMALY_TOTAL_IMPACT_ABSOLUTE",
        ["${AnomalyImpactUsd}"],
        ["GREATER_THAN_OR_EQUAL"],
      ],
      [
        "ANOMALY_TOTAL_IMPACT_PERCENTAGE",
        ["${AnomalyImpactPercent}"],
        ["GREATER_THAN_OR_EQUAL"],
      ],
    ]);
    expect(loadCost().Parameters.AnomalyImpactUsd.Default).toBe(20);
    expect(loadCost().Parameters.AnomalyImpactPercent.Default).toBe(40);
  });

  it("creates the topic policy before anything that publishes to the topic", () => {
    const [policyName] = only("AWS::SNS::TopicPolicy");
    const [, budget] = only("AWS::Budgets::Budget");
    const [, sub] = only("AWS::CE::AnomalySubscription");
    expect(dependsOn(budget)).toContain(policyName);
    expect(dependsOn(sub)).toContain(policyName);
  });
});
