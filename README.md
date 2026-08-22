# 松语 Songyu

一个温暖、轻量的实时聊天室 MVP。用户可以通过邮箱注册账号、选择公共房间、查看在线成员并实时收发消息。

## 技术栈

- React 19 + TypeScript
- Vite
- Supabase Auth
- Supabase PostgreSQL + Realtime + Presence

## 本地运行

需要 Node.js 20 或更高版本。

```bash
npm install
cp .env.example .env.local
npm run dev
```

如果暂时没有配置 Supabase，网站会自动进入体验模式。体验模式的数据不会持久保存，只适合预览界面和交互。

## 配置 Supabase

1. 创建一个 Supabase 项目。
2. 打开 Supabase 的 SQL Editor，执行 `supabase/schema.sql`。
3. 在项目设置中复制 Project URL 和 anon public key。
4. 填写 `.env.local`：

```env
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-key
```

5. 在 Supabase Authentication 设置中填写正式站点 URL。开发阶段可加入 `http://localhost:5173`。

前端只能使用 anon public key，不要把 service role key 放入任何 `VITE_` 环境变量。

## 构建与部署

```bash
npm run build
```

构建结果位于 `dist/`，可以部署到 Nginx、Caddy 或任何静态文件服务器。

Nginx 单页应用配置示例：

```nginx
server {
    listen 80;
    server_name chat.example.com;
    root /var/www/songyu/dist;
    index index.html;

    location / {
        try_files $uri $uri/ /index.html;
    }
}
```

生产环境建议同时启用 HTTPS、安全响应头，并在 Supabase 中限制允许的站点地址。

## 项目结构

```text
src/App.tsx            页面、注册登录与实时聊天逻辑
src/styles.css         响应式视觉样式
supabase/schema.sql    数据表、索引与 RLS 安全策略
public/og.png          分享卡片
```
