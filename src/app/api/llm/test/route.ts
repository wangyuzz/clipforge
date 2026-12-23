export function POST(_request: Request) {
  return Response.json({error:"仅支持燃点 AI 账号，请前往设置管理模型"},{status:403});
}
