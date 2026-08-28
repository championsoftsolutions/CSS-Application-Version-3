/**
 * DPDP Governance Routes
 * Handles data classification, vendor management, and annual review tracking.
 *
 * GET  /api/dpdp-governance/classification   — data classification registry
 * GET  /api/dpdp-governance/vendors          — third-party data processor registry
 * POST /api/dpdp-governance/vendors          — register a vendor
 * GET  /api/dpdp-governance/reviews          — annual privacy review schedule
 * POST /api/dpdp-governance/reviews          — log a completed review
 */

const express = require('express')
const router  = express.Router()
const logger  = require('../services/logger')

// ── Data Classification Registry ─────────────────────────────────────────────
router.get('/classification', (req, res) => {
  res.json({
    status: true,
    classification: [
      {
        category:     'Highly Sensitive',
        color:        '#dc2626',
        description:  'Data that if disclosed could cause significant harm',
        examples:     ['Aadhaar', 'PAN', 'Bank Account', 'Password', 'Biometrics'],
        controls:     ['Encryption at rest', 'Encryption in transit', 'Access logging', 'MFA required'],
        retention:    '7 years or as legally required',
      },
      {
        category:     'Personal Data (PII)',
        color:        '#d97706',
        description:  'Data that can identify an individual',
        examples:     ['Name', 'Mobile', 'Email', 'DOB', 'Address'],
        controls:     ['Access control', 'Audit logging', 'Consent required'],
        retention:    '3 years after last transaction',
      },
      {
        category:     'Business Confidential',
        color:        '#2563eb',
        description:  'Commercially sensitive but not personal',
        examples:     ['Financial records', 'Contracts', 'Pricing', 'Strategies'],
        controls:     ['Role-based access', 'Audit trail'],
        retention:    '7 years',
      },
      {
        category:     'Internal',
        color:        '#16a34a',
        description:  'For internal use only',
        examples:     ['Operational data', 'System logs', 'Internal reports'],
        controls:     ['Employee access only'],
        retention:    '1 year',
      },
      {
        category:     'Public',
        color:        '#6b7280',
        description:  'Safe for public disclosure',
        examples:     ['Product catalogues', 'Public reports', 'Marketing material'],
        controls:     ['None required'],
        retention:    'Indefinite',
      },
    ],
  })
})

// ── Vendor (Data Processor) Registry ─────────────────────────────────────────
const vendors = [
  { id: 1, name: 'PostgreSQL DB Server', type: 'Database', dataShared: ['All PII'], dpa: true,  region: 'India', lastReview: '2024-01-01' },
  { id: 2, name: 'SMTP Email Provider', type: 'Communication', dataShared: ['Email', 'Name'], dpa: false, region: 'India', lastReview: null },
]

router.get('/vendors', (req, res) => {
  res.json({ status: true, vendors, total: vendors.length })
})

router.post('/vendors', (req, res) => {
  const { name, type, dataShared, dpa, region } = req.body
  const vendor = { id: vendors.length + 1, name, type, dataShared, dpa: !!dpa, region, lastReview: null }
  vendors.push(vendor)
  logger.dpdp('VENDOR_REGISTERED', { name, type, region })
  res.json({ status: true, vendor })
})

// ── Annual Privacy Review Tracking ───────────────────────────────────────────
const reviews = []

router.get('/reviews', (req, res) => {
  const nextReview = reviews.length
    ? new Date(new Date(reviews[reviews.length - 1].date).getTime() + 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
    : new Date().toISOString().slice(0, 10)

  res.json({
    status: true,
    reviews,
    nextReviewDue: nextReview,
    overdue: new Date(nextReview) < new Date(),
    requirement: 'DPDP Act 2023 requires annual privacy impact assessment',
  })
})

router.post('/reviews', (req, res) => {
  const { reviewer, findings, score, actions } = req.body
  const review = {
    id:        reviews.length + 1,
    date:      new Date().toISOString().slice(0, 10),
    reviewer,
    findings:  findings || '',
    score:     Number(score) || 0,
    actions:   actions || [],
    nextDue:   new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
  }
  reviews.push(review)
  logger.dpdp('PRIVACY_REVIEW_COMPLETED', { reviewer, score: review.score, nextDue: review.nextDue })
  res.json({ status: true, review })
})

module.exports = router