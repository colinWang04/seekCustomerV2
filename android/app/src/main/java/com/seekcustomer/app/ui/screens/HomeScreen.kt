package com.seekcustomer.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.seekcustomer.app.api.RetrofitClient
import com.seekcustomer.app.data.ApiUtil
import com.seekcustomer.app.model.Stats
import com.seekcustomer.app.ui.components.*
import com.seekcustomer.app.ui.theme.GradientBluePurple
import com.seekcustomer.app.ui.theme.GradientPurplePink

private data class HomeFeature(
    val title: String,
    val subtitle: String,
    val emoji: String,
    val onClick: () -> Unit
)

@Composable
fun HomeScreen(
    onOpenVideos: () -> Unit,
    onOpenXhsPosts: () -> Unit,
    onOpenPublish: () -> Unit,
    onOpenAICreate: () -> Unit,
    onOpenKeywords: () -> Unit,
    onOpenTemplates: () -> Unit,
    onOpenTasks: () -> Unit,
    onOpenLogs: () -> Unit
) {
    var stats by remember { mutableStateOf<Stats?>(null) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    var retryKey by remember { mutableStateOf(0) }

    LaunchedEffect(retryKey) {
        loading = true; error = null
        try {
            val resp = RetrofitClient.api().getStats()
            if (resp.success) {
                stats = ApiUtil.parseItem<Stats>(resp)
            } else error = resp.message ?: "加载失败"
        } catch (e: Exception) { error = "网络错误：${e.message}" }
        loading = false
    }

    when {
        loading -> LoadingBox()
        error != null -> ErrorBox(error, onRetry = { retryKey++ })
        else -> LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            item {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(20.dp))
                        .background(Brush.linearGradient(GradientBluePurple))
                ) {
                    Column(modifier = Modifier.padding(22.dp)) {
                        Text("欢迎使用奇宓AI平台", color = Color.White, fontSize = 22.sp, fontWeight = FontWeight.Bold)
                        Spacer(Modifier.height(6.dp))
                        Text("抖音/小红书自动化运营助手", color = Color.White.copy(alpha = 0.85f), fontSize = 13.sp)
                        Spacer(Modifier.height(14.dp))
                        Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                            Text("开始你的自动化运营之旅", color = Color.White.copy(alpha = 0.7f), fontSize = 12.sp)
                        }
                    }
                }
            }

            item {
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    StatCard("抖音视频", (stats?.totalVideos ?: 0).toString(), Modifier.weight(1f), icon = "🎬", gradient = GradientBluePurple)
                    StatCard("小红书笔记", (stats?.totalXhsPosts ?: 0).toString(), Modifier.weight(1f), icon = "📕", gradient = GradientPurplePink)
                }
            }
            item {
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    StatCard("关键词", (stats?.totalKeywords ?: 0).toString(), Modifier.weight(1f), icon = "🔑")
                    StatCard("自动任务", (stats?.activeTasks ?: 0).toString(), Modifier.weight(1f), icon = "⏰")
                }
            }

            item { Spacer(Modifier.height(4.dp)) }

            item {
                Text("快捷功能", style = MaterialTheme.typography.titleMedium)
                Spacer(Modifier.height(8.dp))
            }

            item {
                val features = listOf(
                    HomeFeature("抖音视频", "查看本地保存视频", "🎬", onOpenVideos),
                    HomeFeature("小红书笔记", "查看本地笔记", "📕", onOpenXhsPosts),
                    HomeFeature("AI 创作", "AI 生成内容", "✨", onOpenAICreate),
                    HomeFeature("发布中心", "发布到平台", "📤", onOpenPublish),
                    HomeFeature("关键词管理", "搜索关键词", "🔑", onOpenKeywords),
                    HomeFeature("评论模板", "评论/回复模板", "💬", onOpenTemplates),
                    HomeFeature("自动任务", "定时自动运营", "⏰", onOpenTasks),
                    HomeFeature("操作日志", "操作记录", "📋", onOpenLogs),
                )
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    features.chunked(2).forEach { rowItems ->
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(12.dp)
                        ) {
                            rowItems.forEach { f ->
                                FeatureCard(
                                    title = f.title,
                                    subtitle = f.subtitle,
                                    emoji = f.emoji,
                                    onClick = f.onClick,
                                    modifier = Modifier.weight(1f)
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}
