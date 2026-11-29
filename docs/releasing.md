# 发布到 npm（维护者）

`@feng-yifan/mdview` 通过 **GitHub Actions + npm OIDC 信任发布（Trusted Publishing）** 发布，**CI 中不保存任何 npm 长期令牌**。

## 一次性准备（只需做一次）

### 1. 首次发布（引导）
新包在 npm 上还没有 Settings 页，无法先配置 trusted publisher，所以第一次必须在本机手动发布一次：

```bash
# 需要 Node >= 24 / npm >= 11.5.1，且账号已开启 2FA / Passkey
npm login --registry=https://registry.npmjs.org
npm publish --access public
```

> 若 `@feng-yifan` 作用域尚不存在，先在 npmjs.com 创建对应的用户/组织作用域。

### 2. 配置 trusted publisher
首次发布后，打开 `https://www.npmjs.com/package/@feng-yifan/mdview` →
**Settings → Trusted publishing → Add trusted publisher**，填写：

| 字段 | 值 |
|------|----|
| Publisher | GitHub Actions |
| Organization or user | `feng-yifan` |
| Repository | `mdview` |
| Workflow filename | `publish.yml`（只写文件名，不含路径） |
| Environment name | 留空 |
| 允许操作 | 勾选 Allow npm publish |

## 发布新版本（日常）

版本标签**不带 `v` 前缀**（`.npmrc` 已设 `tag-version-prefix=`）：

```bash
npm run release        # = npm version patch（生成如 0.3.4 的裸标签）+ 推 main 与标签
```

或手动：

```bash
npm version patch      # 生成裸标签 0.3.4
git push origin main
git push origin 0.3.4  # 推标签即触发 .github/workflows/publish.yml 自动发布
```

流水线会：安装依赖 → 跑测试 → 校验「标签名 == package.json 版本」→ `npm publish --provenance`。

## 常见失败排查

- **被拒 "not authorized / ENEEDAUTH"**：workflow 里没装到 npm ≥ 11.5.1，或 trusted publisher 未配置 / 字段不符。
- **Workflow filename 不匹配**：必须是 `publish.yml`，写错路径或改名都会让 npm 认为来源不可信而拒绝。
- **provenance 报 E422 "Only public source repositories"**：发布 provenance 要求仓库 public（本仓库为 public）。
- **标签触发了但版本没变**：检查标签是否裸 semver（`0.3.4`，不是 `v0.3.4`）且与 `package.json` 版本一致。
