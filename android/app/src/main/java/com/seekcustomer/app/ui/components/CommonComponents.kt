package com.seekcustomer.app.ui.components

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** 居中加载指示器 */
@Composable
fun LoadingBox(modifier: Modifier = Modifier) {
    Box(modifier = modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        CircularProgressIndicator()
    }
}

/** 居中错误提示 */
@Composable
fun ErrorBox(message: String?, modifier: Modifier = Modifier, onRetry: (() -> Unit)? = null) {
    Column(
        modifier = modifier.fillMaxSize().padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Text(message ?: "加载失败", color = MaterialTheme.colorScheme.error, fontSize = 15.sp, textAlign = TextAlign.Center)
        if (onRetry != null) {
            Spacer(Modifier.height(16.dp))
            Button(onClick = onRetry) { Text("重试") }
        }
    }
}

/** 空数据提示 */
@Composable
fun EmptyBox(text: String = "暂无数据", modifier: Modifier = Modifier) {
    Box(modifier = modifier.fillMaxSize().padding(32.dp), contentAlignment = Alignment.Center) {
        Text(text, color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 14.sp)
    }
}

/** 状态徽章（success/failed/running/pending/active...） */
@Composable
fun StatusBadge(status: String?, modifier: Modifier = Modifier) {
    val (text, color) = when (status?.lowercase()) {
        "success", "online", "active", "done", "published", "completed" ->
            "✓ ${status ?: ""}" to Color(0xFF16A34A)
        "failed", "expired", "disabled" ->
            "${status ?: ""}" to Color(0xFFEF4444)
        "running" ->
            "⏳ ${status ?: ""}" to Color(0xFF2563EB)
        "pending", "draft", "offline" ->
            "${status ?: ""}" to Color(0xFFD97706)
        else ->
            (status ?: "-") to MaterialTheme.colorScheme.onSurfaceVariant
    }
    Surface(
        shape = RoundedCornerShape(6.dp),
        color = color.copy(alpha = 0.12f),
        modifier = modifier
    ) {
        Text(
            text,
            color = color,
            fontSize = 11.sp,
            fontWeight = FontWeight.Medium,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp)
        )
    }
}

/** 统计卡片 */
@Composable
fun StatCard(label: String, value: String, modifier: Modifier = Modifier) {
    Card(
        modifier = modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            Text(
                value,
                fontSize = 24.sp,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.primary
            )
            Spacer(Modifier.height(4.dp))
            Text(label, fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/** 功能入口卡片 */
@Composable
fun FeatureCard(
    title: String,
    subtitle: String,
    emoji: String,
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null
) {
    Card(
        modifier = modifier.fillMaxWidth(),
        onClick = { onClick?.invoke() },
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)
    ) {
        Row(
            modifier = Modifier.padding(16.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(emoji, fontSize = 28.sp)
            Spacer(Modifier.width(14.dp))
            Column {
                Text(title, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(2.dp))
                Text(subtitle, fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

/** 数量展示（点赞/评论等） */
fun formatCount(count: Int?): String {
    val n = count ?: 0
    return when {
        n >= 10000 -> String.format(Locale.getDefault(), "%.1fw", n / 10000.0)
        n >= 1000 -> String.format(Locale.getDefault(), "%.1fk", n / 1000.0)
        else -> n.toString()
    }
}

/** 格式化后端时间（datetime('now','localtime') → yyyy-MM-dd HH:mm:ss） */
fun formatTime(s: String?): String {
    if (s.isNullOrBlank()) return ""
    return try {
        // SQLite localtime 格式 "2026-08-03 10:30:00"
        val cleaned = s.replace('T', ' ')
        val parseFmt = if (cleaned.contains('.')) "yyyy-MM-dd HH:mm:ss.SSS" else "yyyy-MM-dd HH:mm:ss"
        val df = SimpleDateFormat(parseFmt, Locale.US)
        val date: Date = df.parse(cleaned) ?: return s
        SimpleDateFormat("MM-dd HH:mm", Locale.getDefault()).format(date)
    } catch (e: Exception) {
        s
    }
}

/** 解析 JSON 数组字符串为字符串列表（用于 hashtags / images） */
fun parseJsonList(json: String?): List<String> {
    if (json.isNullOrBlank()) return emptyList()
    return try {
        val type = object : com.google.gson.reflect.TypeToken<List<String>>() {}.type
        val list: List<String> = com.google.gson.Gson().fromJson(json, type)
        list ?: emptyList()
    } catch (e: Exception) {
        emptyList()
    }
}
