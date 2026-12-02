"""Storefront models (Django 5, MySQL 8)."""

from django.db import models


class Wallet(models.Model):
    customer_id = models.BigIntegerField(unique=True)
    balance_cents = models.BigIntegerField(default=0)
    updated_at = models.DateTimeField(auto_now=True)


class Product(models.Model):
    sku = models.CharField(max_length=64, unique=True)
    name = models.CharField(max_length=200)
    price_cents = models.IntegerField()
    stock = models.IntegerField(default=0)
    # Feature toggles and display options, edited by several admin screens.
    settings = models.JSONField(default=dict)
    # MySQL DATETIME, no fractional seconds.
    updated_at = models.DateTimeField(auto_now=True)


class Order(models.Model):
    customer_id = models.BigIntegerField()
    status = models.CharField(max_length=20, default="pending")  # pending, cancelled, shipped
    note = models.TextField(blank=True)
    total_cents = models.IntegerField()
