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
import com.seekcustomer.app.model.OperationLog
import com.seekcustomer.app.ui.components.*
import kotlinx.coroutines.launch

@Composable
fun LogsScreen() {
    var logs by remember { mutableStateOf<List<OperationLog>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    var retryKey by remember { mutableStateOf(0) }
    val scope = rememberCoroutineScope()

    suspend fun reload() {
        loading = true; error = null
        try {
            val resp = RetrofitClient.api().getLogs(null, 1, 100)
            if (resp.success) logs = ApiUtil.parseList<OperationLog>(resp)
            else error = resp.message ?: "加载失败"
        } catch (e: Exception) { error = "网络错误：${e.message}" }
        loading = false
    }

    LaunchedEffect(retryKey) { reload() }

    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.End
        ) {
            TextButton(onClick = {
                scope.launch {
                    try { RetrofitClient.api().clearLogs(); reload() } catch (_: Exception) {}
                }
            }) { Text("清空日志") }
        }
        when {
            loading -> LoadingBox(Modifier.weight(1f))
            error != null -> ErrorBox(error, Modifier.weight(1f), onRetry = { retryKey++ })
            logs.isEmpty() -> EmptyBox("暂无操作日志", Modifier.weight(1f))
            else -> LazyColumn(
                modifier = Modifier.weight(1f),
                contentPadding = PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                items(logs) { log ->
                    Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), modifier = Modifier.fillMaxWidth()) {
                        Column(modifier = Modifier.padding(12.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(logTypeLabel(log.type), fontWeight = FontWeight.SemiBold, fontSize = 13.sp, modifier = Modifier.weight(1f))
                                StatusBadge(log.status)
                            }
                            Spacer(Modifier.height(4.dp))
                            if (!log.target.isNullOrBlank()) {
                                Text(log.target, fontSize = 12.sp, color = MaterialTheme.colorScheme.primary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                            if (!log.content.isNullOrBlank()) {
                                Text(log.content, fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
                            }
                            Spacer(Modifier.height(4.dp))
                            Text(formatTime(log.createdAt), fontSize = 10.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            }
        }
    }
}

private fun logTypeLabel(type: String?): String = when (type) {
    "login" -> "登录"
    "scrape" -> "抓取"
    "comment" -> "评论"
    "reply" -> "回复"
    "task_run" -> "任务执行"
    "fetch_comments" -> "提取评论"
    "publish" -> "发布"
    else -> type ?: "操作"
}
