package com.seekcustomer.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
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

/** 状态/类型中文化映射 */
private val statusZhMap = mapOf(
    // 状态
    "success" to "成功", "online" to "在线", "active" to "进行中", "done" to "完成",
    "completed" to "已完成", "published" to "已发布", "processing" to "处理中",
    "failed" to "失败", "expired" to "已过期", "disabled" to "已禁用",
    "running" to "生成中", "pending" to "待处理", "draft" to "草稿", "offline" to "离线",
    "waiting" to "等待中", "queued" to "排队中", "paused" to "已暂停", "error" to "出错",
    // 任务/类型
    "general" to "通用", "scrape" to "抓取", "comment" to "评论", "reply" to "回复",
    "mixed" to "混合", "image" to "图片", "video" to "视频", "text" to "文本",
    "douyin" to "抖音", "xiaohongshu" to "小红书",
)

/** 将英文状态/类型值转为中文显示（未匹配则原样返回） */
fun statusText(status: String?): String {
    if (status.isNullOrBlank()) return "-"
    return statusZhMap[status.lowercase()] ?: status
}

/** 状态徽章（success/failed/running/pending/active... 显示中文） */
@Composable
fun StatusBadge(status: String?, modifier: Modifier = Modifier) {
    val (text, color) = when (status?.lowercase()) {
        "success", "online", "active", "done", "published", "completed" ->
            "✓ ${statusText(status)}" to Color(0xFF16A34A)
        "failed", "expired", "disabled", "error" ->
            statusText(status) to Color(0xFFEF4444)
        "running", "processing" ->
            "⏳ ${statusText(status)}" to Color(0xFF2563EB)
        "pending", "draft", "offline", "queued", "waiting" ->
            statusText(status) to Color(0xFFD97706)
        else ->
            statusText(status) to MaterialTheme.colorScheme.onSurfaceVariant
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

/** 分区标题（左侧强调条 + 文字 + 可选副标题） */
@Composable
fun SectionHeader(title: String, subtitle: String? = null, modifier: Modifier = Modifier) {
    Row(modifier = modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Box(
            modifier = Modifier
                .size(width = 4.dp, height = 16.dp)
                .clip(RoundedCornerShape(2.dp))
                .background(MaterialTheme.colorScheme.primary)
        )
        Spacer(Modifier.width(8.dp))
        Text(title, fontSize = 16.sp, fontWeight = FontWeight.Bold)
        if (subtitle != null) {
            Spacer(Modifier.width(8.dp))
            Text(subtitle, fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/** 数据标签 chip（点赞/评论等） */
@Composable
fun InfoChip(text: String, icon: String = "", modifier: Modifier = Modifier, color: Color = MaterialTheme.colorScheme.onSurfaceVariant) {
    Surface(
        shape = RoundedCornerShape(8.dp),
        color = MaterialTheme.colorScheme.surfaceVariant,
        modifier = modifier
    ) {
        Text(
            if (icon.isEmpty()) text else "$icon $text",
            color = color,
            fontSize = 11.sp,
            fontWeight = FontWeight.Medium,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
        )
    }
}

/**
 * 统计卡片（渐变圆角、带图标）
 * @param gradient 可选渐变色（null 用主题 primary）
 */
@Composable
fun StatCard(
    label: String,
    value: String,
    modifier: Modifier = Modifier,
    icon: String = "📊",
    gradient: List<Color>? = null
) {
    val colors = gradient ?: listOf(MaterialTheme.colorScheme.primary, MaterialTheme.colorScheme.secondary)
    Card(
        modifier = modifier.fillMaxWidth(),
        elevation = CardDefaults.cardElevation(defaultElevation = 4.dp),
        shape = RoundedCornerShape(16.dp)
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .background(Brush.linearGradient(colors))
        ) {
            Row(
                modifier = Modifier.padding(16.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Box(
                    modifier = Modifier
                        .size(40.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .background(Color.White.copy(alpha = 0.25f)),
                    contentAlignment = Alignment.Center
                ) {
                    Text(icon, fontSize = 20.sp)
                }
                Spacer(Modifier.width(12.dp))
                Column {
                    Text(
                        value,
                        fontSize = 24.sp,
                        fontWeight = FontWeight.Bold,
                        color = Color.White
                    )
                    Text(label, fontSize = 12.sp, color = Color.White.copy(alpha = 0.9f))
                }
            }
        }
    }
}

/** 功能入口卡片（圆角 + 渐变图标容器 + 阴影） */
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
        elevation = CardDefaults.cardElevation(defaultElevation = 3.dp),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)
    ) {
        Row(
            modifier = Modifier.padding(14.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .size(44.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(MaterialTheme.colorScheme.primary.copy(alpha = 0.1f)),
                contentAlignment = Alignment.Center
            ) {
                Text(emoji, fontSize = 22.sp)
            }
            Spacer(Modifier.width(12.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(title, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(2.dp))
                Text(subtitle, fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Text("›", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 20.sp)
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
