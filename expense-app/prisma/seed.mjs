import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const users = [
  { email: "alex@demo.dev", name: "Alex Employee", role: "EMPLOYEE" },
  { email: "pat@demo.dev", name: "Pat Employee", role: "EMPLOYEE" },
  { email: "sam@demo.dev", name: "Sam Manager", role: "MANAGER" },
];

const policies = [
  {
    name: "Meals per-expense cap",
    ruleType: "PER_EXPENSE_CAP",
    category: "MEALS",
    limitAmount: "75.00",
    severity: "WARN",
  },
  {
    name: "Lodging per-day cap",
    ruleType: "PER_DAY_CAP",
    category: "LODGING",
    limitAmount: "300.00",
    severity: "BLOCK",
  },
  {
    name: "Receipt required above 25",
    ruleType: "RECEIPT_REQUIRED_ABOVE",
    category: null,
    limitAmount: "25.00",
    severity: "BLOCK",
  },
];

for (const u of users) {
  await prisma.user.upsert({
    where: { email: u.email },
    update: { name: u.name, role: u.role },
    create: u,
  });
}

for (const p of policies) {
  await prisma.policyRule.upsert({
    where: { name: p.name },
    update: {
      ruleType: p.ruleType,
      category: p.category,
      limitAmount: p.limitAmount,
      severity: p.severity,
      active: true,
    },
    create: p,
  });
}

const [userCount, policyCount] = await Promise.all([
  prisma.user.count(),
  prisma.policyRule.count(),
]);
console.log(`seed ok: ${userCount} users, ${policyCount} policy rules`);
