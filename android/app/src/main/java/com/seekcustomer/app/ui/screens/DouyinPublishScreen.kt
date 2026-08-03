package com.seekcustomer.app.ui.screens

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.seekcustomer.app.api.RetrofitClient
import com.seekcustomer.app.data.ApiUtil
import com.seekcustomer.app.model.GenTask
import com.seekcustomer.app.ui.components.*
import kotlinx.coroutines.launch

@Composable
fun DouyinPublishScreen() {
    var tasks by remember { mutableStateOf<List<GenTask>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    var retryKey by remember { mutableStateOf(0) }
    var publishingId by remember { mutableStateOf<String?>(null) }
    var resultMsg by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()

    LaunchedEffect(retryKey) {
        loading = true; error = null
        try {
            val resp = RetrofitClient.api().getGenQueue()
            if (resp.success) {
                tasks = ApiUtil.parseList<GenTask>(resp)
                    .filter { it.type == "video" || it.type == null }
            } else error = resp.message ?: "加载失败"
        } catch (e: Exception) { error = "网络错误：${e.message}" }
        loading = false
    }

    Column(modifier = Modifier.fillMaxSize().padding(16.dp)) {
        Text("选择 AI 创作中心的已完成视频，发布到抖音账号", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 13.sp)
        Spacer(Modifier.height(12.dp))

        resultMsg?.let {
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.1f)), modifier = Modifier.fillMaxWidth()) {
                Text(it, modifier = Modifier.padding(12.dp), color = MaterialTheme.colorScheme.primary, fontSize = 13.sp)
            }
            Spacer(Modifier.height(12.dp))
        }

        when {
            loading -> LoadingBox(Modifier.weight(1f))
            error != null -> ErrorBox(error, Modifier.weight(1f), onRetry = { retryKey++ })
            tasks.isEmpty() -> EmptyBox("暂无视频任务\n请先在「AI 创作」中生成视频", Modifier.weight(1f))
            else -> LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                items(tasks) { task ->
                    Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), modifier = Modifier.fillMaxWidth()) {
                        Column(modifier = Modifier.padding(14.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text("视频任务", fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                                StatusBadge(task.status)
                            }
                            Spacer(Modifier.height(6.dp))
                            Text(task.prompt ?: "无描述", fontSize = 13.sp, maxLines = 2, overflow = TextOverflow.Ellipsis, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Spacer(Modifier.height(10.dp))
                            Button(
                                onClick = {
                                    publishingId = task.id
                                    resultMsg = null
                                    scope.launch {
                                        try {
                                            val resp = RetrofitClient.api().publishDouyin(task.id, emptyMap())
                                            resultMsg = resp.message?.ifBlank { if (resp.success) "发布成功" else "发布失败" } ?: "发布失败"
                                            if (resp.success) {
                                                // 刷新
                                                val q = RetrofitClient.api().getGenQueue()
                                                if (q.success) tasks = ApiUtil.parseList<GenTask>(q).filter { it.type == "video" || it.type == null }
                                            }
                                        } catch (e: Exception) {
                                            resultMsg = "发布异常：${e.message}"
                                        }
                                        publishingId = null
                                    }
                                },
                                enabled = publishingId == null && task.status == "done",
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                Text(if (publishingId == task.id) "发布中..." else "发布到抖音")
                            }
                        }
                    }
                }
            }
        }
    }
}
