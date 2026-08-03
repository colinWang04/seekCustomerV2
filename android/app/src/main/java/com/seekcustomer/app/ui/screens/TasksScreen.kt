package com.seekcustomer.app.ui.screens

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.seekcustomer.app.api.RetrofitClient
import com.seekcustomer.app.data.ApiUtil
import com.seekcustomer.app.model.Task
import com.seekcustomer.app.ui.components.*
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TasksScreen() {
    var tasks by remember { mutableStateOf<List<Task>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    var retryKey by remember { mutableStateOf(0) }
    var showAdd by remember { mutableStateOf(false) }
    var runningId by remember { mutableStateOf<Int?>(null) }
    val scope = rememberCoroutineScope()

    suspend fun reload() {
        loading = true; error = null
        try {
            val resp = RetrofitClient.api().getTasks()
            if (resp.success) tasks = ApiUtil.parseList<Task>(resp)
            else error = resp.message ?: "加载失败"
        } catch (e: Exception) { error = "网络错误：${e.message}" }
        loading = false
    }

    LaunchedEffect(retryKey) { reload() }

    Scaffold(floatingActionButton = {
        FloatingActionButton(onClick = { showAdd = true }) { Icon(Icons.Filled.Add, "新增任务") }
    }) { padding ->
        Column(Modifier.padding(padding).fillMaxSize()) {
            when {
                loading -> LoadingBox(Modifier.weight(1f))
                error != null -> ErrorBox(error, Modifier.weight(1f), onRetry = { retryKey++ })
                tasks.isEmpty() -> EmptyBox("暂无自动任务", Modifier.weight(1f))
                else -> LazyColumn(
                    modifier = Modifier.weight(1f),
                    contentPadding = PaddingValues(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    items(tasks) { task ->
                        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), modifier = Modifier.fillMaxWidth()) {
                            Column(modifier = Modifier.padding(14.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(task.name, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                                    StatusBadge(task.status)
                                }
                                Spacer(Modifier.height(6.dp))
                                Text("类型：${typeLabel(task.type)}", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                if (!task.schedule.isNullOrBlank()) {
                                    Text("计划：${task.schedule}", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                                Spacer(Modifier.height(8.dp))
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    OutlinedButton(
                                        onClick = {
                                            runningId = task.id
                                            scope.launch {
                                                try { RetrofitClient.api().runTask(task.id) } catch (_: Exception) {}
                                                runningId = null
                                            }
                                        },
                                        enabled = runningId == null,
                                        modifier = Modifier.weight(1f)
                                    ) { Text("立即执行") }
                                    IconButton(onClick = {
                                        scope.launch {
                                            try { RetrofitClient.api().deleteTask(task.id); tasks = tasks.filter { it.id != task.id } } catch (_: Exception) {}
                                        }
                                    }) { Icon(Icons.Filled.Delete, "删除", tint = MaterialTheme.colorScheme.error) }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (showAdd) {
        AddTaskDialog(
            onDismiss = { showAdd = false },
            onSave = { name, type, interval ->
                scope.launch {
                    try {
                        RetrofitClient.api().createTask(
                            mapOf(
                                "name" to name,
                                "type" to type,
                                "keyword_ids" to listOf<Int>(),
                                "interval_minutes" to interval,
                                "status" to "active"
                            )
                        )
                        showAdd = false
                        reload()
                    } catch (_: Exception) {}
                }
            }
        )
    }
}

private fun typeLabel(type: String?): String = when (type) {
    "scrape" -> "抓取视频"
    "comment" -> "自动评论"
    "reply" -> "自动回复"
    "mixed" -> "混合任务"
    else -> type ?: "-"
}

@Composable
private fun AddTaskDialog(
    onDismiss: () -> Unit,
    onSave: (String, String, Int) -> Unit
) {
    var name by remember { mutableStateOf("") }
    var type by remember { mutableStateOf("scrape") }
    var interval by remember { mutableStateOf("60") }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("新增自动任务") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("任务名称") }, singleLine = true)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf("scrape" to "抓取", "comment" to "评论", "reply" to "回复", "mixed" to "混合").forEach { (key, label) ->
                        FilterChip(selected = type == key, onClick = { type = key }, label = { Text(label) })
                    }
                }
                OutlinedTextField(
                    value = interval,
                    onValueChange = { interval = it.filter { c -> c.isDigit() } },
                    label = { Text("执行间隔（分钟）") },
                    singleLine = true
                )
                Text("提示：任务需要绑定关键词和模板，可在网页版补充配置。", fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        },
        confirmButton = {
            TextButton(
                onClick = { if (name.isNotBlank()) onSave(name.trim(), type, interval.toIntOrNull() ?: 60) },
                enabled = name.isNotBlank()
            ) { Text("确定") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } }
    )
}
