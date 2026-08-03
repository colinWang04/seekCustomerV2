# 寻客 Android 原生 App

寻客平台系统的配套 Android 应用，使用 **Kotlin + Jetpack Compose** 原生开发，直接对接后端 `SeekCustomer V2` 的 REST API。

## 功能模块

与网页版功能一致，App 提供以下模块：

| 模块 | 说明 |
|---|---|
| 用户登录 | 对接 `/api/user/login`，token 本地持久化 |
| 抖音视频列表 | 查看本地保存的抖音视频，支持按关键词筛选 |
| 抖音视频发布 | 将 AI 创作中心生成的视频发布到抖音账号 |
| 小红书笔记列表 | 查看本地保存的小红书笔记 |
| 小红书笔记发布 | 将 AI 生成图文笔记发布到小红书账号 |
| 关键词管理 | 抖音/小红书搜索关键词增删查 |
| 评论模板 | 评论/回复话术模板管理 |
| 自动任务 | 查看/新建/执行自动抓取与评论任务 |
| AI 创作 | 腾讯云文生图/文生视频、AI 生成小红书笔记、生成队列 |
| 发布中心 | 查看已发布到抖音/小红书的内容 |
| 操作日志 | 查看系统操作记录 |
| 服务器配置 | 可配置后端服务器地址 |

## 技术栈

- Kotlin 1.9.22 + Jetpack Compose (Material 3)
- Retrofit 2 + OkHttp 3 + Gson（网络层，带 token 拦截器）
- Coil（图片加载）
- DataStore（token / 服务器地址持久化）
- Navigation Compose（页面路由）
- 底部导航 5 个 Tab：首页 / 抖音 / 小红书 / 运营 / 我的

## 构建环境

- Android SDK：platform 34，build-tools 34.0.0+
- JDK：17+（JDK 21 已验证可用）
- Gradle wrapper 8.9（AGP 8.2.2）
- SDK 路径在 `local.properties` 中配置

## 构建

```bash
cd android
./gradlew assembleDebug        # Windows: gradlew.bat assembleDebug
```

APK 输出：`app/build/outputs/apk/debug/app-debug.apk`

## 运行与连接服务器

1. 启动后端服务：`npm start`（默认 http://localhost:3000）
2. **Android 模拟器**：默认服务器地址 `http://10.0.2.2:3000/api/` 直接可用
3. **真机**：在 App「我的 → 设置」中把服务器地址改为 `http://<电脑局域网IP>:3000/api/`
   - 需保证手机与电脑在同一局域网，且电脑防火墙允许 3000 端口

## 代码结构

```
app/src/main/java/com/seekcustomer/app/
├── MainActivity.kt          # 入口，登录态判断
├── api/ApiService.kt        # Retrofit 接口定义 + 客户端
├── data/
│   ├── TokenStore.kt        # token/服务器地址存储
│   ├── AuthInterceptor.kt   # 自动附加 Authorization 头
│   └── ApiUtil.kt           # 响应数据解析工具
├── model/Models.kt          # 数据模型
└── ui/
    ├── LoginScreen.kt       # 登录页
    ├── MainScreen.kt        # 主框架（底部导航）
    ├── theme/               # 主题
    ├── components/          # 通用组件
    └── screens/             # 各功能页面
```
