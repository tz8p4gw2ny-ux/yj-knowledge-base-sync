import { endpoint, ReaderError } from "./service.ts";

export interface Deployment {
  server: string;
  name: string;
  allowHttpPilot: boolean;
}

export function deploymentFrom(value: unknown): Deployment {
  if (!value || typeof value !== "object") throw new Error("部署配置格式有误。");
  const item = value as Record<string, unknown>;
  if (typeof item.server !== "string" || typeof item.name !== "string" || !item.name.trim() || item.name.length > 64) {
    throw new Error("部署配置缺少服务器地址或显示名称。");
  }
  return { server: endpoint(item.server).href.replace(/\/$/, ""), name: item.name.trim(), allowHttpPilot: false };
}

export function readDeployment(text: string): Deployment {
  let input: unknown;
  try { input = JSON.parse(text); }
  catch { throw new ReaderError("无法读取连接配置，请选择管理员提供的 JSON 文件。"); }
  if (input && typeof input === "object" && Object.keys(input).some(key => !["server", "name", "allowHttpPilot"].includes(key))) {
    throw new ReaderError("连接配置只允许服务器地址和名称，请勿导入含账号、密码或令牌的文件。");
  }
  try { return deploymentFrom(input); }
  catch { throw new ReaderError("连接配置格式或服务器地址有误。"); }
}

export function loginTarget(deployment: Deployment | null, boundServer?: string): Deployment | null {
  if (boundServer && boundServer !== deployment?.server) {
    return { server: boundServer, name: "当前仓库的知识库", allowHttpPilot: false };
  }
  return deployment;
}
