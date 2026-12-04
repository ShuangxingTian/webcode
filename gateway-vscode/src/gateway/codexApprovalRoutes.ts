import type express from 'express';

import {
    listCodexApprovals,
    resolveCodexApproval
} from '../tools/codex-subagent';

export function registerCodexApprovalRoutes(app: express.Express): void {
    app.get('/v1/codex/approvals', (_req, res) => {
        res.json({ approvals: listCodexApprovals() });
    });

    app.post('/v1/codex/approvals/decision', (req, res) => {
        if (!isRecord(req.body) || typeof req.body.id !== 'string' || typeof req.body.approved !== 'boolean') {
            res.status(400).json({ success: false, error: 'Approval id and boolean approved are required.' });
            return;
        }
        const resolved = resolveCodexApproval(req.body.id, req.body.approved);
        if (!resolved) {
            res.status(404).json({ success: false, error: 'Codex approval is no longer pending.' });
            return;
        }
        res.json({ success: true });
    });
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
