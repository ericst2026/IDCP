"""Streams and message queues.

Kafka is read like a table: every topic partition's offset range is split into pages, so a run reads a fixed,
replayable slice; the watermark is the next offset per partition, so the next run continues from there.
Queues (RabbitMQ, SQS, MQTT) are *drained*: messages are stored as a snapshot in the run's work area and only
acknowledged after the snapshot page is stored, so nothing is lost if a run stops.
"""

from __future__ import annotations

import json
import math
import time
from typing import Any

from .base import Connector, ConnectorError, bool_setting, field, json_value, key_of, require, timed, to_jsonable, conn_string_field

CAT = "Streams & queues"
AUTH = "Authentication"
ADV = "Options"


def _decode(b: bytes | None):
    if b is None:
        return None
    try:
        s = b.decode("utf-8")
    except UnicodeDecodeError:
        import base64

        return {"base64": base64.b64encode(b).decode()}
    return json_value(s)


# ====================================================================== Kafka

class Kafka(Connector):
    stable_partitions = True
    kind, label, category = "kafka", "Apache Kafka", CAT
    description = "Kafka and compatibles (Confluent, Redpanda, MSK, Event Hubs)."
    capabilities = {"records", "write", "incremental", "browse"}
    requires = ["kafka-python"]
    target_label = "Topic"
    query_label = ""
    fields = [field("bootstrap_servers", "Bootstrap servers", required=True, placeholder="broker1:9092,broker2:9092"),
              field("security_protocol", "Security protocol", "select", section=AUTH, default="PLAINTEXT",
                    options=["PLAINTEXT", "SSL", "SASL_PLAINTEXT", "SASL_SSL"]),
              field("sasl_mechanism", "SASL mechanism", "select", section=AUTH, default="PLAIN", options=["PLAIN", "SCRAM-SHA-256", "SCRAM-SHA-512"],
                    show_if={"security_protocol": ["SASL_PLAINTEXT", "SASL_SSL"]}),
              field("username", "User name", section=AUTH, show_if={"security_protocol": ["SASL_PLAINTEXT", "SASL_SSL"]}),
              field("password", "Password", "password", section=AUTH, secret=True, show_if={"security_protocol": ["SASL_PLAINTEXT", "SASL_SSL"]}),
              field("ca_cert", "CA certificate (PEM)", "file", section=AUTH, accept=".pem,.crt", show_if={"security_protocol": ["SSL", "SASL_SSL"]}),
              field("start_from", "First run starts at", "select", section=ADV, default="earliest", options=["earliest", "latest"])]

    def _kw(self) -> dict:
        kw: dict[str, Any] = {"bootstrap_servers": [s.strip() for s in str(self.s.get("bootstrap_servers")).split(",") if s.strip()],
                              "security_protocol": self.s.get("security_protocol") or "PLAINTEXT", "request_timeout_ms": 30000}
        if "SASL" in kw["security_protocol"]:
            kw.update(sasl_mechanism=self.s.get("sasl_mechanism") or "PLAIN", sasl_plain_username=self.s.get("username"),
                      sasl_plain_password=self.s.get("password"))
        if self.s.get("ca_cert") and "SSL" in kw["security_protocol"]:
            import os
            import tempfile

            fd, path = tempfile.mkstemp(suffix=".pem")
            with os.fdopen(fd, "w") as f:
                f.write(self.s["ca_cert"])
            kw["ssl_cafile"] = path
        return kw

    def _consumer(self):
        kafka = require("kafka", "kafka-python")
        return kafka.KafkaConsumer(enable_auto_commit=False, consumer_timeout_ms=10000, group_id=None, **self._kw())

    def test(self):
        def go():
            c = self._consumer()
            try:
                return {"topics": len(c.topics())}
            finally:
                c.close()
        return timed(go)

    def browse(self, path=None):
        kafka = require("kafka", "kafka-python")
        c = self._consumer()
        try:
            if not path:
                return [{"name": t, "kind": "topic", "path": t, "target": t} for t in sorted(c.topics()) if not t.startswith("__")]
            tps = [kafka.TopicPartition(path, p) for p in sorted(c.partitions_for_topic(path) or [])]
            b, e = c.beginning_offsets(tps), c.end_offsets(tps)
            return [{"name": f"partition {tp.partition}", "kind": "partition", "path": f"{path}/{tp.partition}",
                     "detail": f"offsets {b[tp]}..{e[tp]} ({e[tp] - b[tp]} messages)"} for tp in tps]
        finally:
            c.close()

    def partitions(self, spec):
        kafka = require("kafka", "kafka-python")
        topic = spec.get("target")
        size = max(1, int(spec.get("page_size") or 1000))
        since = spec.get("since") if isinstance(spec.get("since"), dict) else {}
        c = self._consumer()
        try:
            parts = c.partitions_for_topic(topic)
            if parts is None:
                raise ConnectorError(f"topic {topic!r} not found")
            tps = [kafka.TopicPartition(topic, p) for p in sorted(parts)]
            begin, end = c.beginning_offsets(tps), c.end_offsets(tps)
        finally:
            c.close()
        out = []
        for tp in tps:
            start = since.get(str(tp.partition))
            if start is None:
                start = begin[tp] if (self.s.get("start_from") or "earliest") == "earliest" or since else end[tp]
            start = max(int(start), begin[tp])
            stop = end[tp]
            if start >= stop:
                continue
            for s in range(start, stop, size):
                e = min(stop, s + size)
                out.append({"topic": topic, "p": tp.partition, "s": s, "e": e, "wm": {str(tp.partition): e}})
        return out

    def read(self, part):
        kafka = require("kafka", "kafka-python")
        tp = kafka.TopicPartition(part["topic"], part["p"])
        stop = part["e"] if not part.get("limit") else min(part["e"], part["s"] + int(part["limit"]))
        c = self._consumer()
        rows = []
        try:
            c.assign([tp])
            c.seek(tp, part["s"])
            deadline = time.time() + 120
            while time.time() < deadline:
                batch = c.poll(timeout_ms=2000, max_records=1000)
                for msg in batch.get(tp, []):
                    if msg.offset >= stop:
                        break
                    rows.append({"key": _decode(msg.key), "value": _decode(msg.value), "partition": msg.partition, "offset": msg.offset,
                                 "timestamp": msg.timestamp, "headers": {k: _decode(v) for k, v in (msg.headers or [])}})
                if rows and rows[-1]["offset"] >= stop - 1:
                    break
                if c.position(tp) >= stop:
                    break
        finally:
            c.close()
        return rows

    def sample(self, spec, limit=20):
        parts = self.partitions({**spec, "page_size": limit})
        return self.read({**parts[0], "limit": limit}) if parts else []

    def write(self, spec, rows):
        kafka = require("kafka", "kafka-python")
        p = kafka.KafkaProducer(acks="all", **self._kw())
        try:
            for r in rows:
                k = key_of(r, spec.get("key"))
                p.send(spec["target"], key=k.encode() if k else None, value=json.dumps(r, ensure_ascii=False, default=str).encode())
            p.flush(60)
        finally:
            p.close()
        return len(rows)


# ====================================================================== RabbitMQ

class RabbitMQ(Connector):
    kind, label, category = "rabbitmq", "RabbitMQ (AMQP 0-9-1)", CAT
    description = "RabbitMQ and AMQP 0-9-1 brokers. Reading removes messages."
    capabilities = {"stream", "write", "browse"}
    destructive = True
    requires = ["pika"]
    target_label = "Queue (reading) / routing key (writing)"
    url_scheme, url_example = "amqp", "amqp://user:password@host:5672/vhost  (amqps:// for TLS)"
    fields = [conn_string_field(example=url_example),
              field("host", "Host", required=True, url_part=True), field("port", "Port", "number", default=5672, url_part=True),
              field("vhost", "Virtual host", default="/", url_part=True),
              field("username", "User name", section=AUTH, default="guest", url_part=True),
              field("password", "Password", "password", section=AUTH, secret=True, url_part=True),
              field("tls", "Use TLS", "boolean", section=AUTH, url_part=True),
              field("exchange", "Exchange for writing", section=ADV, default="", help="Empty: the default exchange (routing key = queue name)")]

    def _conn(self):
        pika = require("pika")
        if self.url_mode():
            params = pika.URLParameters(self.s["url"])
        else:
            import ssl

            kw: dict[str, Any] = {}
            if bool_setting(self.s.get("tls")):
                kw["ssl_options"] = pika.SSLOptions(ssl.create_default_context())
            params = pika.ConnectionParameters(host=self.s.get("host"), port=int(self.s.get("port") or 5672),
                                               virtual_host=self.s.get("vhost") or "/",
                                               credentials=pika.PlainCredentials(self.s.get("username") or "guest", self.s.get("password") or "guest"), **kw)
        return pika.BlockingConnection(params)

    def test(self):
        def go():
            c = self._conn()
            v = c._impl.server_properties.get("version")  # noqa: SLF001
            c.close()
            return {"server": v.decode() if isinstance(v, bytes) else v}
        return timed(go)

    def browse(self, path=None):
        if not path:
            return []
        c = self._conn()
        try:
            q = c.channel().queue_declare(queue=path, passive=True)
            return [{"name": path, "kind": "queue", "path": path, "target": path, "detail": f"{q.method.message_count} messages, {q.method.consumer_count} consumers"}]
        finally:
            c.close()

    def pages(self, spec):
        """basic_get up to page_size messages; ack them when the next page is requested (= the previous page is stored)."""
        size = max(1, int(spec.get("page_size") or 500))
        max_items = int(spec.get("max_items") or 0)
        c = self._conn()
        ch = c.channel()
        taken = 0
        try:
            while True:
                page, last = [], None
                while len(page) < size and (not max_items or taken + len(page) < max_items):
                    method, props, body = ch.basic_get(spec["target"], auto_ack=False)
                    if method is None:
                        break
                    last = method.delivery_tag
                    v = _decode(body)
                    page.append({**(v if isinstance(v, dict) else {"value": v}), "_routing_key": method.routing_key,
                                 "_headers": to_jsonable(props.headers or {})})
                if not page:
                    return
                yield page
                ch.basic_ack(delivery_tag=last, multiple=True)
                taken += len(page)
                if max_items and taken >= max_items:
                    return
        finally:
            try:
                c.close()  # unacked messages of an interrupted page return to the queue
            except Exception:  # noqa: BLE001
                pass

    def write(self, spec, rows):
        pika = require("pika")
        c = self._conn()
        try:
            ch = c.channel()
            ch.confirm_delivery()
            for r in rows:
                ch.basic_publish(exchange=self.s.get("exchange") or "", routing_key=spec["target"],
                                 body=json.dumps(r, ensure_ascii=False, default=str).encode(),
                                 properties=pika.BasicProperties(content_type="application/json", delivery_mode=2))
        finally:
            c.close()
        return len(rows)


# ====================================================================== Amazon SQS

class SQS(Connector):
    kind, label, category = "sqs", "Amazon SQS", CAT
    description = "Amazon SQS (also ElasticMQ). Reading removes messages."
    capabilities = {"stream", "write", "browse"}
    destructive = True
    requires = ["boto3"]
    target_label = "Queue name or URL"
    fields = [field("region", "Region"), field("endpoint_url", "Endpoint URL", section=ADV),
              field("access_key", "Access key ID", section=AUTH, help="Empty: the nodes' IAM role / environment"),
              field("secret_key", "Secret access key", "password", section=AUTH, secret=True)]

    def _c(self):
        boto3 = require("boto3")
        kw = {"region_name": self.s.get("region") or "us-east-1"}
        if self.s.get("endpoint_url"):
            kw["endpoint_url"] = self.s["endpoint_url"]
        if self.s.get("access_key"):
            kw.update(aws_access_key_id=self.s["access_key"], aws_secret_access_key=self.s.get("secret_key"))
        return boto3.client("sqs", **kw)

    def _url(self, c, q):
        return q if str(q).startswith("http") else c.get_queue_url(QueueName=q)["QueueUrl"]

    def test(self):
        return timed(lambda: {"queues": len(self._c().list_queues(MaxResults=100).get("QueueUrls", []))})

    def browse(self, path=None):
        c = self._c()
        return [{"name": u.rsplit("/", 1)[-1], "kind": "queue", "path": u, "target": u.rsplit("/", 1)[-1]} for u in c.list_queues().get("QueueUrls", [])]

    def pages(self, spec):
        c = self._c()
        url = self._url(c, spec["target"])
        size = max(1, int(spec.get("page_size") or 500))
        max_items = int(spec.get("max_items") or 0)
        taken = 0
        while True:
            page, handles = [], []
            while len(page) < size:
                r = c.receive_message(QueueUrl=url, MaxNumberOfMessages=min(10, size - len(page)), WaitTimeSeconds=1, VisibilityTimeout=600)
                msgs = r.get("Messages", [])
                if not msgs:
                    break
                for m in msgs:
                    v = json_value(m["Body"])
                    page.append({**(v if isinstance(v, dict) else {"value": v}), "_message_id": m["MessageId"]})
                    handles.append(m["ReceiptHandle"])
            if not page:
                return
            yield page
            for i in range(0, len(handles), 10):
                c.delete_message_batch(QueueUrl=url, Entries=[{"Id": str(j), "ReceiptHandle": h} for j, h in enumerate(handles[i:i + 10])])
            taken += len(page)
            if max_items and taken >= max_items:
                return

    def write(self, spec, rows):
        c = self._c()
        url = self._url(c, spec["target"])
        for i in range(0, len(rows), 10):
            c.send_message_batch(QueueUrl=url, Entries=[{"Id": str(j), "MessageBody": json.dumps(r, ensure_ascii=False, default=str)}
                                                        for j, r in enumerate(rows[i:i + 10])])
        return len(rows)


# ====================================================================== MQTT

class MQTT(Connector):
    kind, label, category = "mqtt", "MQTT", CAT
    description = "MQTT brokers (Mosquitto, EMQX, HiveMQ, AWS IoT)."
    capabilities = {"stream", "write"}
    destructive = True
    requires = ["paho-mqtt"]
    target_label = "Topic (wildcards + and # allowed for reading)"
    fields = [field("host", "Broker host", required=True), field("port", "Port", "number", default=1883),
              field("tls", "Use TLS", "boolean", section=AUTH),
              field("username", "User name", section=AUTH), field("password", "Password", "password", section=AUTH, secret=True),
              field("client_id", "Client id (persistent session)", section=ADV, help="Set it to receive messages queued while the flow was not running"),
              field("collect_seconds", "Collect for (seconds)", "number", section=ADV, default=10),
              field("qos", "QoS", "select", section=ADV, default="1", options=["0", "1", "2"])]

    def _client(self):
        mqtt = require("paho.mqtt.client", "paho-mqtt")
        cid = self.s.get("client_id") or ""
        try:
            c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=cid, clean_session=not bool(cid))
        except AttributeError:  # paho-mqtt 1.x
            c = mqtt.Client(client_id=cid, clean_session=not bool(cid))
        if self.s.get("username"):
            c.username_pw_set(self.s["username"], self.s.get("password"))
        if bool_setting(self.s.get("tls")):
            c.tls_set()
        c.connect(self.s.get("host"), int(self.s.get("port") or 1883), keepalive=30)
        return c

    def test(self):
        def go():
            c = self._client()
            c.disconnect()
            return {}
        return timed(go)

    def pages(self, spec):
        got: list = []
        c = self._client()
        c.on_message = lambda _c, _u, m: got.append({"topic": m.topic, "value": _decode(m.payload), "retained": bool(m.retain)})
        c.subscribe(spec["target"], qos=int(self.s.get("qos") or 1))
        c.loop_start()
        time.sleep(float(self.s.get("collect_seconds") or 10))
        c.loop_stop()
        c.disconnect()
        size = max(1, int(spec.get("page_size") or 500))
        for i in range(0, len(got), size):
            yield got[i:i + size]

    def write(self, spec, rows):
        c = self._client()
        c.loop_start()
        try:
            for r in rows:
                topic = spec["target"].format(**r) if "{" in spec["target"] else spec["target"]
                c.publish(topic, json.dumps(r, ensure_ascii=False, default=str), qos=int(self.s.get("qos") or 1)).wait_for_publish(30)
        finally:
            c.loop_stop()
            c.disconnect()
        return len(rows)


CONNECTORS = [Kafka, RabbitMQ, SQS, MQTT]
