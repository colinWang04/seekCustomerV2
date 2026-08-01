# -*- coding: utf-8 -*-
"""
微信 AI 自动回复监听脚本（基于 pyweixin + pywinauto，支持微信 4.1+）

方案（最终版）：
  用 Navigator.open_dialog_window 在微信【主界面】打开指定用户的聊天窗口（不用独立窗口，
  因为微信 4.1.12 下独立窗口 mmui::ChatSingleWindow 打不开）。
  用 pywinauto 实时轮询主界面右侧聊天消息列表(mmui::RecyclerListView 的 ListItem)，
  通过 Tools.is_my_bubble 过滤自己发的消息，命中关键词 → 调 LLM → 在输入框实时输入并发送。

日志同时输出到控制台 + 文件：data/wechat_auto.log
"""
import os
import sys
import io
import json
import time
import sqlite3
import urllib.request
from concurrent.futures import ThreadPoolExecutor

# 编码
if hasattr(sys.stdout, 'buffer'):
    sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
    sys.stderr = io.TextIOWrapper(sys.stderr.buffer, encoding='utf-8')


# ============ 日志同时输出到控制台 + 日志文件 ============
LOG_FILE = os.environ.get('WECHAT_AUTO_LOG', 'd:/project_workBuddy/seekCustomerV2/data/wechat_auto.log')

class TeeStream:
    def __init__(self, stream):
        self.stream = stream
        try:
            self.logf = open(LOG_FILE, 'a', encoding='utf-8')
        except Exception:
            self.logf = None
    def write(self, data):
        self.stream.write(data)
        if self.logf:
            try:
                self.logf.write(data)
                self.logf.flush()
            except Exception:
                pass
    def flush(self):
        self.stream.flush()
        if self.logf:
            try:
                self.logf.flush()
            except Exception:
                pass

sys.stdout = TeeStream(sys.stdout)
sys.stderr = TeeStream(sys.stderr)
print('[listener] 日志已写入文件: %s' % LOG_FILE)

# pyweixin 源码路径
sys.path.insert(0, 'd:/project_workBuddy/pywechat/src')

from pyweixin import Navigator, GlobalConfig
from pyweixin.WeChatTools import Tools

DB_PATH = os.environ.get('WECHAT_AUTO_DB', 'd:/project_workBuddy/seekCustomerV2/data/seek.db')
LLM_CONFIG = os.environ.get('WECHAT_AUTO_LLM', 'd:/project_workBuddy/seekCustomerV2/data/llm_config.json')
USER_ID = int(os.environ.get('WECHAT_AUTO_USER', '1'))

GlobalConfig.close_weixin = False


# ============ 配置读取 ============
def load_config():
    try:
        conn = sqlite3.connect(DB_PATH, timeout=10)
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            'SELECT * FROM wechat_auto_config WHERE user_id=? ORDER BY id DESC LIMIT 1',
            (USER_ID,)
        ).fetchone()
        conn.close()
        if row:
            def arr(v):
                try:
                    x = json.loads(v or '[]')
                    return x if isinstance(x, list) else []
                except Exception:
                    return []
            return {
                'target_friends': arr(row['target_friends']),
                'keywords': arr(row['keywords']),
                'prompt': row['prompt'] or '',
                'duration': row['duration'] or '10min',
                'chat_only': bool(row['chat_only']),
                'enabled': bool(row['enabled']),
            }
    except Exception as e:
        print('[listener] 读取配置失败:', e)
    return {'target_friends': [], 'keywords': [], 'prompt': '', 'duration': '10min', 'chat_only': True, 'enabled': False}


def load_llm():
    try:
        with open(LLM_CONFIG, 'r', encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return {}


def parse_duration(d):
    d = d or '10min'
    if d.endswith('min'):
        return int(d.replace('min', '')) * 60
    if d.endswith('h'):
        return int(d.replace('h', '')) * 3600
    try:
        return int(d)
    except Exception:
        return 600


# ============ LLM 调用 ============
def call_llm(friend, message, prompt):
    cfg = load_llm()
    api_key = cfg.get('apiKey')
    if not api_key:
        print('[listener] LLM 未配置')
        return None
    base_url = (cfg.get('baseUrl') or 'https://api.openai.com/v1').rstrip('/')
    model = cfg.get('model') or 'gpt-3.5-turbo'

    system_prompt = prompt or (
        '你是一个专业的获客助理，正在帮一位商家通过微信与潜在客户沟通。'
        '客户发来了消息，请你以自然、热情、专业的口吻回复，目的是建立信任并引导客户进一步咨询或留下联系方式。'
        '回复要求：使用中文，语气亲切自然，像一个真实的人在聊天；不要机器人腔调；控制在80字以内；不要编造产品信息。'
    )
    body = json.dumps({
        'model': model,
        'messages': [
            {'role': 'system', 'content': system_prompt},
            {'role': 'user', 'content': '客户「%s」发来消息：%s\n请生成回复。' % (friend, message)}
        ],
        'max_tokens': 300,
        'temperature': 0.7,
        'stream': False
    }).encode('utf-8')

    req = urllib.request.Request(
        base_url + '/chat/completions',
        data=body,
        headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + api_key}
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            data = json.loads(resp.read().decode('utf-8'))
            content = data['choices'][0]['message']['content']
            return content.strip()
    except Exception as e:
        print('[listener] LLM 调用失败:', e)
        return None


# ============ 消息记录 ============
def save_message(friend, content, reply, triggered):
    try:
        conn = sqlite3.connect(DB_PATH, timeout=10)
        conn.execute(
            'INSERT INTO wechat_auto_messages (user_id, friend, content, reply, triggered, ai_reply) VALUES (?,?,?,?,?,?)',
            (USER_ID, friend, content, reply, 1 if triggered else 0, 1 if reply else 0)
        )
        conn.commit()
        conn.close()
    except Exception as e:
        print('[listener] 保存消息失败:', e)


# ============ 定位主界面聊天控件 ============
def locate_chat(main_window, friend):
    """定位主界面右侧聊天区域的消息列表和输入框"""
    # 消息列表：class=mmui::RecyclerListView（聊天记录）
    chat_list = None
    try:
        lists = main_window.descendants(control_type='List')
        for l in lists:
            try:
                if l.class_name() == 'mmui::RecyclerListView':
                    chat_list = l
                    break
            except Exception:
                continue
    except Exception as e:
        print('[listener] 定位消息列表异常:', e)
    if chat_list is None:
        print('[listener] 未找到聊天消息列表(mmui::RecyclerListView)')
        return None, None

    # 输入框：chat_input_field（auto_id）或 Edit
    edit = None
    try:
        edit = main_window.child_window(auto_id='chat_input_field', control_type='Edit')
        edit.exists(timeout=1)
    except Exception:
        edit = None
    if edit is None:
        try:
            edits = main_window.descendants(control_type='Edit')
            # 取最后一个 Edit（通常是最底部输入框）
            if edits:
                edit = edits[-1]
        except Exception:
            edit = None
    return chat_list, edit


# ============ 单个好友实时轮询（主界面方案） ============
def monitor_friend(friend, duration, keywords, prompt):
    print('[listener] ===== 开始监听 %s 时长=%ss =====' % (friend, parse_duration(duration)))
    # [步骤1] 在主界面打开好友聊天窗口
    try:
        mw = Navigator.open_dialog_window(friend=friend, search_pages=0)
        print('[listener] [步骤1] 主界面打开 %s 聊天成功' % friend)
    except Exception as e:
        print('[listener] [步骤1] 打开 %s 聊天失败: %s' % (friend, e))
        import traceback; traceback.print_exc()
        return

    # [步骤2] 定位消息列表和输入框
    chat_list, edit = locate_chat(mw, friend)
    if chat_list is None:
        print('[listener] [步骤2] 消息列表定位失败，退出')
        return
    if edit is None:
        print('[listener] [步骤2] 输入框定位失败（将继续尝试轮询，发送可能失败）')
    else:
        print('[listener] [步骤2] 消息列表+输入框定位成功')

    seen = set()
    sent = set()
    end = time.time() + parse_duration(duration)

    # ============ 判断工具 ============
    def is_chat_item(item):
        """判断是否为聊天内容项（排除时间戳/系统项）"""
        try:
            return item.class_name() == 'mmui::ChatTextItemView'
        except Exception:
            return True

    def is_other_msg(item):
        """判断是否为对方发的消息。
        用消息项截图的气泡x中心位置判断（比 Tools.is_my_bubble 稳定）：
        对方气泡在左侧(中心<图宽/2)，自己气泡在右侧(中心>图宽/2)。
        截图不稳定时（如看到别的内容）默认按对方处理（宁可发错一条也不漏对方）。"""
        try:
            img = item.capture_as_image()
            w, h = img.size
            px = img.load()
            bg_dark = (0x1E, 0x1E, 0x1F)
            bg_light = (0xFA, 0xFA, 0xFA)
            def not_bg(r, g, b):
                d1 = sum((a-b)**2 for a, b in zip((r,g,b), bg_dark))**0.5
                d2 = sum((a-b)**2 for a, b in zip((r,g,b), bg_light))**0.5
                return d1 > 60 and d2 > 60
            col = [0] * w
            for x in range(w):
                for y in range(0, h, 2):
                    try:
                        r, g, b = px[x, y]
                        if not_bg(r, g, b): col[x] += 1
                    except Exception:
                        pass
            if max(col) == 0:
                return True  # 截图全背景
            maxc = max(col)
            bubble_cols = [x for x, c in enumerate(col) if c > maxc * 0.3]
            if not bubble_cols:
                return True  # 找不到气泡
            center = (min(bubble_cols) + max(bubble_cols)) / 2
            ratio = center / w
            # 中心<0.45 → 左侧气泡（对方） 中心>0.55 → 右侧（自己）
            # 0.45~0.55 不确定时默认按对方（宁可发错一条也不漏对方）
            if ratio < 0.45:
                return True  # 对方
            elif ratio > 0.55:
                return False  # 自己
            else:
                return True  # 不确定时默认按对方
        except Exception as e:
            print('[listener] 气泡判断异常(默认按对方处理): %s' % e)
            return True

    def build_seen(items):
        """返回 (seen集合, 最后一条聊天消息item或None)"""
        s = set()
        last_chat = None
        for item in items:
            try:
                if not is_chat_item(item):
                    continue
                t = item.window_text().strip()
                if not t:
                    continue
                s.add(t)
                last_chat = item
            except Exception:
                continue
        return s, last_chat

    # [步骤3] 读取基线消息
    try:
        base_items = chat_list.children(control_type='ListItem')
        seen, last_chat = build_seen(base_items)
        print('[listener] [步骤3] 基线聊天消息数=%s' % len(seen))
        # 基线逻辑：若最后一条聊天消息是对方发的（未被回复），立即触发回复
        if last_chat is not None and is_other_msg(last_chat):
            last_text = last_chat.window_text().strip()
            print('[listener] [步骤3] 基线最后一条是对方消息，立即回复: %r' % last_text[:40])
            _do_reply(friend, last_text, keywords, prompt, edit, seen, sent)
    except Exception as e:
        print('[listener] [步骤3] 读基线异常: %s' % e)

    # [步骤4] 进入实时轮询
    round_no = 0
    print('[listener] [步骤4] 进入轮询循环（每2秒扫一次，持续 %s 秒）' % parse_duration(duration))
    while time.time() < end:
        round_no += 1
        try:
            items = chat_list.children(control_type='ListItem')
            for item in items:
                if not is_chat_item(item):
                    continue  # 跳过时间戳/系统项
                text = item.window_text().strip()
                if not text:
                    continue
                if text in seen:
                    continue
                seen.add(text)
                if text in sent:
                    print('[listener] [轮询%d] 跳过自己AI回复: %r' % (round_no, text[:40]))
                    continue
                # 判断是否对方发的（取反 is_my_bubble）
                if not is_other_msg(item):
                    print('[listener] [轮询%d] 自己发的消息，跳过: %r' % (round_no, text[:40]))
                    continue
                # 关键词过滤
                if keywords and not any(k and k in text for k in keywords):
                    print('[listener] [轮询%d] 消息不命中关键词，跳过: %r' % (round_no, text[:40]))
                    continue
                _do_reply(friend, text, keywords, prompt, edit, seen, sent, round_no)
        except Exception as e:
            print('[listener] [轮询%d] 轮询异常: %s' % (round_no, e))
        time.sleep(2)

    print('[listener] ===== %s 监听结束（共 %d 轮）=====' % (friend, round_no))


def _do_reply(friend, text, keywords, prompt, edit, seen, sent, round_no=None):
    """生成 AI 回复并发送"""
    tag = '基线' if round_no is None else ('轮询%d' % round_no)
    print('[listener] [%s] 命中对方消息，调LLM: %r' % (tag, text[:60]))
    try:
        reply = call_llm(friend, text, prompt)
        print('[listener] [步骤6] LLM 返回: %r' % (reply[:80] if reply else 'None'))
    except Exception as e:
        print('[listener] [步骤6] LLM 调用异常: %s' % e)
        reply = None
    save_message(friend, text, reply, True)
    if reply:
        if edit is None:
            print('[listener] [步骤7] 无输入框，无法发送')
            return
        try:
            print('[listener] [步骤7] 输入回复到输入框...')
            edit.set_edit_text(reply)
            time.sleep(0.5)
            print('[listener] [步骤7] 按 Enter 发送...')
            edit.wrapper_object().type_keys('{ENTER}')
            time.sleep(0.5)
            sent.add(reply)
            print('[listener] [步骤7] 已回复 %s: %s' % (friend, reply[:60]))
        except Exception as e:
            print('[listener] [步骤7] 输入/发送失败: %s' % e)
            import traceback; traceback.print_exc()
    else:
        print('[listener] [步骤6] %s 未生成回复' % friend)


def main():
    cfg = load_config()
    print('[listener] 配置加载完成, target=%s keywords=%s enabled=%s duration=%s' % (
        cfg['target_friends'], cfg['keywords'], cfg['enabled'], cfg['duration']))
    if not cfg['enabled']:
        print('[listener] 自动回复开关未开启，退出')
        return
    targets = cfg['target_friends']
    if not targets:
        print('[listener] 未配置指定用户，退出')
        return

    duration = cfg['duration'] or '10min'
    keywords = cfg['keywords'] or []
    prompt = cfg['prompt'] or ''

    print('[listener] 启动微信自动回复，监听用户=%s 关键词=%s 时长=%s' % (targets, keywords, duration))

    # 逐个监听（主界面方案；多线程会抢主界面焦点，故串行，单用户最常见）
    for f in targets:
        monitor_friend(f, duration, keywords, prompt)

    print('[listener] 全部监听完成')


if __name__ == '__main__':
    main()
