<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // The create_companies_table migration already defines this index,
        // so this only adds it to databases created before that.
        if (! Schema::hasIndex('companies', 'companies_external_id_unique')) {
            Schema::table('companies', function (Blueprint $table) {
                $table->unique('external_id');
            });
        }
    }

    public function down(): void
    {
        Schema::table('companies', function (Blueprint $table) {
            $table->dropUnique(['external_id']);
        });
    }
};

