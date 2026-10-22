<?php
/**
 * api/monitor.php — per-run logging, staleness checks, and change-based alerts
 * for refresh_cache.php.
 */

function mon_log(string $msg): void {
    if (!is_dir(LOG_DIR)) @mkdir(LOG_DIR, 0755, true);
    $file = LOG_DIR . 'refresh_' . date('Y-m-d') . '.log';
    @file_put_contents($file, date('Y-m-d H:i:s') . '  ' . $msg . PHP_EOL, FILE_APPEND | LOCK_EX);
}

function mon_prune_logs(): void {
    foreach (glob(LOG_DIR . 'refresh_*.log') ?: [] as $f) {
        if (filemtime($f) < time() - LOG_KEEP_DAYS * 86400) @unlink($f);
    }
}

// Newest reading already in the cache (used when the API call fails)
function mon_cached_latest(string $id): ?string {
    $p = CACHE_DIR . $id . '.json';
    if (!file_exists($p)) return null;
    $d = json_decode(file_get_contents($p), true);
    return $d['latest_datetime'] ?? null;
}

// Returns [status, detail] where status is 'ok' | 'fail' | 'stale'
function mon_classify(?string $error, int $http, ?string $latest): array {
    if ($error !== null) return ['fail', "HTTP {$http}: {$error}"];
    if ($latest === null) return ['stale', 'no readings returned'];
    $age_h = (time() - strtotime($latest)) / 3600;
    if ($age_h > STALE_HOURS) return ['stale', sprintf('newest reading is %.1f h old', $age_h)];
    return ['ok', ''];
}

function mon_process_alerts(array $checks): void {
    $state_file = LOG_DIR . 'alert_state.json';
    $state = file_exists($state_file)
        ? (json_decode(file_get_contents($state_file), true) ?: [])
        : [];
    $now = time();
    $new = $recovered = $ongoing = [];

    foreach ($checks as $id => $c) {
        $prev = $state[$id] ?? ['status' => 'ok', 'count' => 0, 'since' => $now,
                                'last_alert' => 0, 'alerted' => false];

        if ($c['status'] !== 'fail') {   // only API/HTTP failures alert; stale is log-only
            if ($prev['alerted']) {
                $c['down_hours'] = round(($now - $prev['since']) / 3600, 1);
                $recovered[] = $c;
            }
            $state[$id] = ['status' => 'ok', 'count' => 0, 'since' => $now,
                           'last_alert' => 0, 'alerted' => false];
            continue;
        }

        $s = $prev;
        if ($prev['status'] === 'ok') { $s['since'] = $now; $s['count'] = 0; }
        $s['status'] = $c['status'];
        $s['count']++;
        $c['down_hours'] = round(($now - $s['since']) / 3600, 1);

        if (!$s['alerted'] && $s['count'] >= ALERT_AFTER_RUNS) {
            $new[] = $c;
            $s['alerted'] = true;
            $s['last_alert'] = $now;
        } elseif ($s['alerted'] && $now - $s['last_alert'] >= ALERT_REMINDER_HOURS * 3600) {
            $ongoing[] = $c;
            $s['last_alert'] = $now;
        }
        $state[$id] = $s;
    }

    if ($new || $recovered || $ongoing) {
        $fmt = fn($c) => sprintf("  %-10s %-28s %s%s", $c['id'], $c['name'], $c['detail'],
                          isset($c['down_hours']) ? " (down {$c['down_hours']} h)" : '');
        $body = '';
        if ($new)       $body .= "NEW PROBLEMS\n"   . implode("\n", array_map($fmt, $new)) . "\n\n";
        if ($ongoing)   $body .= "STILL FAILING\n"  . implode("\n", array_map($fmt, $ongoing)) . "\n\n";
        if ($recovered) $body .= "RECOVERED\n"      . implode("\n", array_map(
                                   fn($c) => sprintf("  %-10s %-28s back after %s h", $c['id'], $c['name'], $c['down_hours']),
                                   $recovered)) . "\n\n";
        $body .= 'Run time: ' . date('Y-m-d H:i:s T') . "\nLog: " . LOG_DIR;

        $bad = count($new) + count($ongoing);
        $subject = '[Slope monitoring] '
                 . ($bad ? "{$bad} station(s) failing" : '')
                 . ($bad && $recovered ? ', ' : '')
                 . ($recovered ? count($recovered) . ' recovered' : '');

        // If the send fails, don't save state, so the alert is retried next run
        if (!mon_send_alert($subject, $body)) return;
    }

    @file_put_contents($state_file, json_encode($state, JSON_PRETTY_PRINT), LOCK_EX);
}

function mon_send_alert(string $subject, string $body): bool {
    $ok = false;

    if (ALERT_METHOD === 'powerautomate') {
        if (!ALERT_FLOW_URL) { mon_log('ALERT FAILED: SLOPE_ALERT_FLOW_URL not set'); return false; }
        $ch = curl_init(ALERT_FLOW_URL);
        curl_setopt_array($ch, [
            CURLOPT_POST           => true,
            CURLOPT_HTTPHEADER     => ['Content-Type: application/json'],
            CURLOPT_POSTFIELDS     => json_encode(['subject' => $subject, 'body' => $body]),
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT        => 30,
        ]);
        $resp = curl_exec($ch);
        $code = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $err  = curl_error($ch);
        curl_close($ch);
        $ok = ($code >= 200 && $code < 300);
        if (!$ok) mon_log("ALERT FAILED: flow returned HTTP {$code} {$err} " . substr((string)$resp, 0, 200));
    } else {
        require_once __DIR__ . '/lib/PHPMailer/src/Exception.php';
        require_once __DIR__ . '/lib/PHPMailer/src/PHPMailer.php';
        require_once __DIR__ . '/lib/PHPMailer/src/SMTP.php';
        $mail = new PHPMailer\PHPMailer\PHPMailer(true);
        try {
            $mail->isSMTP();
            $mail->Host = SMTP_HOST;
            $mail->Port = SMTP_PORT;
            if (SMTP_USER !== '') {
                $mail->SMTPAuth   = true;
                $mail->Username   = SMTP_USER;
                $mail->Password   = SMTP_PASS;
                $mail->SMTPSecure = PHPMailer\PHPMailer\PHPMailer::ENCRYPTION_STARTTLS;
            }
            $mail->setFrom(ALERT_FROM, 'KGS Slope Monitoring');
            foreach (explode(',', ALERT_TO) as $to) $mail->addAddress(trim($to));
            $mail->Subject = $subject;
            $mail->Body    = $body;   // plain text
            $mail->send();
            $ok = true;
        } catch (\Exception $e) {
            mon_log('ALERT FAILED: ' . $mail->ErrorInfo);
        }
    }

    if ($ok) mon_log('ALERT SENT: ' . $subject);
    return $ok;
}