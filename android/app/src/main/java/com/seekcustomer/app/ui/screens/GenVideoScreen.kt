package com.seekcustomer.app.ui.screens

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.seekcustomer.app.api.RetrofitClient
import com.seekcustomer.app.data.ApiUtil
import com.seekcustomer.app.model.GenTask
import com.seekcustomer.app.ui.components.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun GenVideoScreen() {
    var theme by remember { mutableStateOf("") }
    var refUrl by remember { mutableStateOf("") }
    var queue by remember { mutableStateOf<List<GenTask>>(emptyList()) }
    var resultMsg by remember { mutableStateOf<String?>(null) }
    var submitting by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    suspend fun loadQueue() {
        try {
            val resp = RetrofitClient.api().getGenQueue()
            if (resp.success) {
                queue = ApiUtil.parseList<GenTask>(resp).filter { it.type == "video" }
            }
        } catch (_: Exception) {}
    }

    LaunchedEffect(Unit) {
        loadQueue()
        while (true) {
            delay(5000)
            loadQueue()
        }
    }

    Column(modifier = Modifier.fillMaxSize().padding(16.dp)) {
        // 输入区
        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), modifier = Modifier.fillMaxWidth()) {
            Column(modifier = Modifier.padding(16.dp)) {
                Text("AI 视频生成（可模仿）", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(4.dp))
                Text("描述想要生成的主题；可粘贴参考视频链接，AI 将模仿其风格生成。", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Spacer(Modifier.height(10.dp))
                OutlinedTextField(
                    value = refUrl,
                    onValueChange = { refUrl = it },
                    label = { Text("参考视频链接（可选）") },
                    placeholder = { Text("https://www.douyin.com/video/...") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(Modifier.height(8.dp))
                OutlinedTextField(
                    value = theme,
                    onValueChange = { theme = it },
                    label = { Text("视频主题描述") },
                    placeholder = { Text("例如：美甲宣传视频，卡通风格，节奏明快") },
                    minLines = 3,
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(Modifier.height(10.dp))
                Button(
                    onClick = {
                        scope.launch {
                            submitting = true
                            resultMsg = null
                            try {
                                val finalDesc = if (refUrl.isNotBlank()) {
                                    "参考此视频${refUrl.trim()}，${theme.trim()}"
                                } else theme.trim()
                                val resp = RetrofitClient.api().genVideo(mapOf("theme" to finalDesc))
                                resultMsg = resp.message ?: "已加入生成队列，视频生成较慢请耐心等待"
                                theme = ""
                                refUrl = ""
                                loadQueue()
                            } catch (e: Exception) { resultMsg = "提交失败：${e.message}" }
                            submitting = false
                        }
                    },
                    enabled = theme.isNotBlank() && !submitting,
                    modifier = Modifier.fillMaxWidth()
                ) { Text(if (submitting) "提交中..." else "生成视频") }
            }
        }

        Spacer(Modifier.height(16.dp))

        Text("我的生成任务", fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.height(8.dp))

        resultMsg?.let {
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.1f)), modifier = Modifier.fillMaxWidth()) {
                Text(it, modifier = Modifier.padding(12.dp), color = MaterialTheme.colorScheme.primary, fontSize = 13.sp)
            }
            Spacer(Modifier.height(8.dp))
        }

        if (queue.isEmpty()) {
            EmptyBox("暂无视频生成任务", Modifier.weight(1f))
        } else {
            LazyColumn(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                items(queue) { task ->
                    Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), modifier = Modifier.fillMaxWidth()) {
                        Column(modifier = Modifier.padding(12.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text("🎬", fontSize = 18.sp)
                                Spacer(Modifier.width(10.dp))
                                Text(
                                    task.prompt ?: task.id,
                                    fontSize = 13.sp,
                                    modifier = Modifier.weight(1f),
                                    maxLines = 2
                                )
                                Spacer(Modifier.width(8.dp))
                                StatusBadge(task.status)
                            }
                            if (!task.id.isNullOrBlank()) {
                                Spacer(Modifier.height(4.dp))
                                Text(task.id, fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                    }
                }
            }
        }
    }
}
