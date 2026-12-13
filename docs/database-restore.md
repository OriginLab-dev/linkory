# Linkory database backup and restore

## Production status

The local configuration uses a MongoDB Atlas host. The production project, cluster tier, backup policy, storage configuration, and alert routing still need confirmation in the Atlas console. The local drill below completed with synthetic data. A hosted restore drill remains pending. Complete it before changing production in a way that could put data at risk.

## Backup policy to apply

- Confirm the production cluster and its supported backup options in Atlas. For an eligible Dedicated cluster, use Cloud Backup with one daily snapshot and 30 days of daily retention as the initial policy. Confirm that a 24-hour recovery point fits the business requirement. Enable continuous backup only if the required recovery point is shorter and the operator has approved the plan and cost. [Atlas backup options by tier](https://www.mongodb.com/docs/atlas/backup-restore-cluster/)
- Keep snapshots in provider-managed storage outside the application server. Where the tier and data residency policy allow it, copy snapshots to an approved second region. If exporting to object storage, use an encrypted private bucket in an approved account and region, block public access, and scope access to the backup and recovery identities. Record the locations, encryption configuration, access owners, and effective retention in the operations inventory. [Atlas Cloud Backup storage and copy options](https://www.mongodb.com/docs/atlas/backup-restore-cluster/)
- Route the snapshot schedule, snapshot age, fallback failure, and restore result alerts to the operator responsible for Linkory. For daily backups, set the oldest acceptable snapshot age to the agreed recovery point plus the expected snapshot completion window. Verify the first scheduled snapshot and the alert destination before treating the policy as active. [Atlas backup alert conditions](https://www.mongodb.com/docs/atlas/reference/alert-conditions/#cloud-backup-alerts)

## Restore procedure

1. An authorized Atlas Project Backup Manager or Project Owner initiates the restore using the organization’s approved identity. Obtain any temporary validation database credential through the approved secret store. Keep credentials, snapshot URLs, and record contents out of the drill report. [Atlas backup roles](https://www.mongodb.com/docs/atlas/backup/cloud-backup/overview/)
2. For a drill, use a snapshot from a synthetic source configured with the same backup policy. Confirm the target is a separate, disposable non-production cluster and that its database is empty. Check the source and destination identifiers and tier compatibility before submitting the restore. Record the snapshot completion time and start the recovery timer when submitting the restore. [Atlas snapshot restore and target requirements](https://www.mongodb.com/docs/atlas/backup/cloud-backup/restore-from-snapshot/)
3. Wait for Atlas to mark the restore successful. Compare collection names, document counts, and index definitions against the source fixture. Verify the expected invoice number and amount, inventory balance, and a shop and owner membership. Point a non-production Linkory instance at the restore target. Confirm its database connection and verify that a synthetic owner can sign in and load the expected workspace.
4. Record the restore duration and the time through application verification, the source and target tiers and regions, the snapshot age, the checks that passed, and any discrepancies. Revoke temporary validation credentials and dispose of the synthetic target under the organization's normal cleanup policy.

## Local synthetic drill

On 2026-12-13, MongoDB Database Tools 100.17.0 archived a synthetic Linkory database on a loopback MongoDB 8.2.6 replica set and restored it into a different database on a second loopback replica set. `mongodump` used `--db`, `--archive`, and `--gzip`. `mongorestore` used `--archive`, `--gzip`, `--nsInclude`, `--nsFrom`, `--nsTo`, and `--stopOnError`. The target was empty before restore. [MongoDB Database Tools namespace restore example](https://www.mongodb.com/docs/database-tools/mongorestore/mongorestore-examples/)

| Check | Result |
| --- | --- |
| Dump | 0.32 seconds |
| Archive restore | 1.42 seconds |
| Start of restore through authenticated workspace access | 1.86 seconds |
| Collections, document counts, and indexes | 26 collections and 85 index definitions matched |
| Critical records | Synthetic invoice and inventory balance matched exactly |
| Application connectivity | Restored owner signed in and loaded the workspace |

The measured times exclude cluster provisioning and use a small local fixture. Measure the hosted recovery time separately.
