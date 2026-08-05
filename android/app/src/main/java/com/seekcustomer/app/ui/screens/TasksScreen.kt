package com.seekcustomer.app.ui.screens

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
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
import com.seekcustomer.app.model.Template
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
                        Card(
                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                            elevation = CardDefaults.cardElevation(defaultElevation = 3.dp),
                            shape = RoundedCornerShape(14.dp),
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Column(modifier = Modifier.padding(14.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(
                                        when (task.type) { "scrape" -> "📥"; "comment" -> "💬"; "reply" -> "↩️"; "mixed" -> "🔄"; else -> "📌" },
                                        fontSize = 16.sp
                                    )
                                    Spacer(Modifier.width(8.dp))
                                    Text(task.name, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                                    StatusBadge(task.status)
                                }
                                Spacer(Modifier.height(8.dp))
                                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    InfoChip("${typeLabel(task.type)}")
                                    if (task.type == "monitor_reply") {
                                        val platform = if (task.monitorPlatform == "xiaohongshu") "小红书" else "抖音"
                                        InfoChip(platform)
                                        val count = monitorTargetCount(task.monitorIds)
                                        InfoChip("$count 个目标")
                                    }
                                    if (!task.schedule.isNullOrBlank()) {
                                        InfoChip("计划：${task.schedule}")
                                    }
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
            onSave = { name, type, interval, monitorPlatform, monitorIds, templateId ->
                scope.launch {
                    try {
                        val isMonitor = type == "monitor_reply"
                        RetrofitClient.api().createTask(
                            mapOf(
                                "name" to name,
                                "type" to type,
                                "keyword_ids" to listOf<Int>(),
                                "interval_minutes" to interval,
                                "status" to "active",
                                "monitor_platform" to (if (isMonitor) monitorPlatform else ""),
                                "monitor_ids" to (if (isMonitor) monitorIds else listOf<String>()),
                                "template_id" to templateId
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
    "monitor_reply" -> "监控回复"
    else -> statusText(type)
}

/** 解析 monitor_ids 的 JSON 数组长度 */
private fun monitorTargetCount(monitorIds: String?): Int {
    if (monitorIds.isNullOrBlank()) return 0
    return try {
        val s = monitorIds.trim()
        if (s.startsWith("[")) {
            org.json.JSONArray(s).length()
        } else {
            s.split(",").map { it.trim() }.filter { it.isNotBlank() }.size
        }
    } catch (_: Exception) { 0 }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AddTaskDialog(
    onDismiss: () -> Unit,
    onSave: (String, String, Int, String, List<String>, Int) -> Unit
) {
    var name by remember { mutableStateOf("") }
    var type by remember { mutableStateOf("scrape") }
    var interval by remember { mutableStateOf("60") }
    var monitorPlatform by remember { mutableStateOf("douyin") }
    var monitorIdsText by remember { mutableStateOf("") }
    var templates by remember { mutableStateOf<List<Template>>(emptyList()) }
    var templateId by remember { mutableStateOf(0) }
    var templateExpanded by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val isMonitor = type == "monitor_reply"

    // 加载回复模板
    LaunchedEffect(Unit) {
        scope.launch {
            try {
                val resp = RetrofitClient.api().getTemplates(null, 0)
                if (resp.success) templates = ApiUtil.parseList<Template>(resp)
            } catch (_: Exception) {}
        }
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("新增自动任务") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("任务名称") }, singleLine = true)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf(
                        "scrape" to "抓取", "comment" to "评论", "reply" to "回复",
                        "mixed" to "混合", "monitor_reply" to "监控回复"
                    ).forEach { (key, label) ->
                        FilterChip(selected = type == key, onClick = { type = key }, label = { Text(label) })
                    }
                }

                if (isMonitor) {
                    // 监控自动回复：选平台 + 输入目标 ID
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("监控平台：", fontSize = 13.sp)
                        listOf("douyin" to "抖音", "xiaohongshu" to "小红书").forEach { (key, label) ->
                            FilterChip(selected = monitorPlatform == key, onClick = { monitorPlatform = key }, label = { Text(label) })
                        }
                    }
                    OutlinedTextField(
                        value = monitorIdsText,
                        onValueChange = { monitorIdsText = it },
                        label = { Text("监控目标 ID（逗号分隔）") },
                        placeholder = { Text(if (monitorPlatform == "douyin") "例如：7300000000000000000,7300000000000000001" else "例如：note_id_1,note_id_2") },
                        minLines = 2
                    )
                    Text("填入要监控的抖音视频 ID 或小红书笔记 ID，出现新评论时自动回复。", fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }

                // 回复模板选择器
                ExposedDropdownMenuBox(
                    expanded = templateExpanded,
                    onExpandedChange = { templateExpanded = it }
                ) {
                    OutlinedTextField(
                        value = templates.firstOrNull { it.id == templateId }?.name
                            ?: if (templateId == 0) "" else "模板 #$templateId",
                        onValueChange = {},
                        readOnly = true,
                        label = { Text("回复模板") },
                        placeholder = { Text(if (templates.isEmpty()) "暂无模板，请先到「模板管理」创建" else "请选择回复模板") },
                        trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = templateExpanded) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth().menuAnchor()
                    )
                    ExposedDropdownMenu(
                        expanded = templateExpanded,
                        onDismissRequest = { templateExpanded = false }
                    ) {
                        if (templates.isEmpty()) {
                            DropdownMenuItem(text = { Text("暂无模板") }, onClick = { templateExpanded = false })
                        } else {
                            templates.forEach { t ->
                                DropdownMenuItem(
                                    text = { Text(t.name ?: "模板 #${t.id}") },
                                    onClick = { templateId = t.id; templateExpanded = false }
                                )
                            }
                        }
                    }
                }

                OutlinedTextField(
                    value = interval,
                    onValueChange = { interval = it.filter { c -> c.isDigit() } },
                    label = { Text("执行间隔（分钟）") },
                    singleLine = true
                )
            }
        },
        confirmButton = {
            TextButton(
                onClick = {
                    if (name.isNotBlank()) {
                        val monitorIds = if (isMonitor)
                            monitorIdsText.split(",").map { it.trim() }.filter { it.isNotBlank() }
                        else emptyList()
                        if (isMonitor && monitorIds.isEmpty()) return@TextButton
                        onSave(name.trim(), type, interval.toIntOrNull() ?: 60, monitorPlatform, monitorIds, templateId)
                    }
                },
                enabled = name.isNotBlank()
            ) { Text("确定") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } }
    )
}
