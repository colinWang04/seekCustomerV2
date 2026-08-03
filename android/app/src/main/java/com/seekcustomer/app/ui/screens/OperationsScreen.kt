package com.seekcustomer.app.ui.screens

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.seekcustomer.app.ui.components.FeatureCard

@Composable
fun OperationsScreen(
    onOpenKeywords: () -> Unit,
    onOpenTemplates: () -> Unit,
    onOpenTasks: () -> Unit,
    onOpenLogs: () -> Unit,
    onOpenGenImage: () -> Unit,
    onOpenGenVideo: () -> Unit
) {
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        item { FeatureCard("关键词管理", "维护抖音/小红书搜索关键词", "🔑", onClick = onOpenKeywords) }
        item { FeatureCard("评论模板", "评论/回复话术模板管理", "💬", onClick = onOpenTemplates) }
        item { FeatureCard("自动任务", "配置定时自动抓取与评论任务", "⏰", onClick = onOpenTasks) }
        item { FeatureCard("操作日志", "查看系统操作记录", "📋", onClick = onOpenLogs) }
        item { FeatureCard("生成图片", "AI 文生图，生成小红书配图", "🖼️", onClick = onOpenGenImage) }
        item { FeatureCard("模仿生成视频", "参考视频链接，AI 生成同类视频", "🎬", onClick = onOpenGenVideo) }
    }
}
