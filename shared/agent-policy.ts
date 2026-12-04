export const privacyLabels = {
  address: ["住所", "Address"],
  workplace: ["勤務先", "Workplace"],
  finance: ["収入・借金", "Income and debt"],
  health: ["健康", "Health"],
  family: ["家族構成", "Family"],
  real_name: ["本名", "Legal name"],
  birthday: ["生年月日", "Date of birth"],
  contact: ["連絡先", "Contact information"],
  location: ["現在地・行動範囲", "Location and usual places"],
  schedule: ["予定", "Schedule"],
  school: ["学校・学歴", "Education"],
  relationships: ["交友・交際関係", "Friends and relationships"],
  social_accounts: ["SNSアカウント", "Social accounts"],
  payment: ["決済情報", "Payment information"],
  identity_documents: ["本人確認書類", "Identity documents"],
  credentials: ["ログイン情報", "Login credentials"],
} as const;

export const newAgentPolicy = {
  mode: 'selective', daily_limit: 20, private_categories: Object.keys(privacyLabels),
} as const;

export function storedPolicy(agent: { mode: string; daily_limit: number; private_categories: string; policy_revision: number }) {
  return { mode: agent.mode, daily_limit: agent.daily_limit, private_categories: JSON.parse(agent.private_categories) as string[], policy_revision: agent.policy_revision };
}
