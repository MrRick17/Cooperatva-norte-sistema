document.addEventListener('DOMContentLoaded', () => {
    
    const firebaseConfig = {
        apiKey: "AIzaSyDLYshRQQn3S9Rg8Vq5BB5mEIa0PiPNuqo",
        authDomain: "cooperativa-norte.firebaseapp.com",
        projectId: "cooperativa-norte",
        storageBucket: "cooperativa-norte.firebasestorage.app",
        messagingSenderId: "325556620984",
        appId: "1:325556620984:web:25944b557a571156a82e4d"
    };

    if (!firebase.apps.length) {
        firebase.initializeApp(firebaseConfig);
    }
    const db = firebase.firestore();

    db.enablePersistence({ synchronizeTabs: true }).catch((err) => {
        console.warn("Persistencia offline:", err.code);
    });

    const refDirectorio = db.collection("cooperativa").doc("directorio");
    const colAfiliados = refDirectorio.collection("afiliados");
    const colPagos = refDirectorio.collection("pagos");

    let clientes = [];
    let pagosEnRevision = [];

    window.mostrarToast = (titulo, mensaje) => {
        const toast = document.getElementById('toast-notificacion');
        if(!toast) return;
        document.getElementById('toast-titulo').textContent = titulo;
        document.getElementById('toast-mensaje').textContent = mensaje;
        toast.classList.add('mostrar');
        setTimeout(() => toast.classList.remove('mostrar'), 4000);
    };

    function escucharNubeEnTiempoReal() {
        let afiliadosListos = false;
        let pagosListos = false;

        const actualizarVista = () => {
            const buscador = document.getElementById('buscador-clientes');
            renderizarClientes(buscador ? buscador.value : '');
            if (afiliadosListos && pagosListos) {
                const loader = document.getElementById('global-loader');
                if (loader) loader.classList.add('oculto');
            }
        };

        colAfiliados.onSnapshot((snapshot) => {
            clientes = snapshot.docs.map(doc => doc.data());
            afiliadosListos = true;
            actualizarVista();
        }, (error) => {
            console.error("Error Firebase Afiliados:", error);
            mostrarToast("Error", "Problemas de conexión al cargar afiliados.");
        });

        colPagos.where("estado", "==", "revision").onSnapshot((snapshot) => {
            pagosEnRevision = snapshot.docs.map(doc => doc.data());
            pagosListos = true;
            actualizarVista();
        }, (error) => {
            console.error("Error Firebase Pagos:", error);
        });
    }

    const renderizarClientes = (filtro = '') => {
        const grid = document.getElementById('clientes-grid');
        if (!grid) return;
        grid.innerHTML = '';

        const filtrados = clientes.filter(c => 
            (c.nombre && c.nombre.toLowerCase().includes(filtro.toLowerCase())) || 
            (c.cedula && c.cedula.toLowerCase().includes(filtro.toLowerCase()))
        );

        if (filtrados.length === 0) {
            grid.innerHTML = `<p style="text-align:center; grid-column:1/-1; padding:20px; color:#6B7280;">No hay afiliados que coincidan.</p>`;
            return;
        }

        filtrados.forEach(c => {
            const reportesPendientes = pagosEnRevision.filter(p => p.clienteId == c.id || p.cedula === c.cedula);
            const tieneRevision = reportesPendientes.length > 0;

            let badgeClass = tieneRevision ? 'badge-revision' : (c.estado === 'aldia' ? 'badge-aldia' : 'badge-vencida');
            let estadoTexto = tieneRevision ? `En Revisión (${reportesPendientes.length})` : (c.estado === 'aldia' ? 'Al Día' : 'Atrasado');
            let cardClass = tieneRevision ? 'card-revision' : (c.estado === 'atrasado' ? 'card-alerta' : 'card-ok');
            let fechaF = c.fechaVencimiento ? new Date(c.fechaVencimiento).toLocaleDateString('es-ES') : 'N/A';

            grid.innerHTML += `
                <div class="cliente-card ${cardClass}">
                    <div class="cliente-card__header">
                        <div>
                            <h3 style="margin:0; font-size:1.1rem; color:#1F2937;">${c.nombre}</h3>
                            <p style="margin:2px 0 0 0; font-size:0.8rem; color:#6B7280;">N° Asociado: <strong>${c.numeroAsociado || 'N/A'}</strong> | C.I: ${c.cedula}</p>
                            <p style="margin:2px 0 0 0; font-size:0.8rem; color:#6B7280;">Registro Funerario: <strong>${c.contrato || 'N/A'}</strong></p>
                        </div>
                        <span class="badge ${badgeClass}">${estadoTexto}</span>
                    </div>
                    <div class="cliente-servicios" style="background:#F9FAFB; padding:12px; border-radius:8px; margin:15px 0;">
                        <p style="margin:0; font-size:0.85rem;"><i class="fa-solid fa-calendar" style="color:#006412;"></i> Vence: <strong>${fechaF}</strong></p>
                        ${tieneRevision ? `<p style="margin:6px 0 0 0; font-size:0.78rem; color:#B49020;"><i class="fa-solid fa-clock"></i> Tiene ${reportesPendientes.length} pago(s) esperando aprobación.</p>` : ''}
                    </div>
                    <div class="cliente-card__actions">
                        <button class="btn-accion-cliente" onclick="abrirModalPago(${c.id}, '${(c.nombre || '').replace(/'/g, "\\'")}')" style="background:#006412; color:white; border:none; border-radius: 6px; padding: 10px 0; cursor: pointer; font-weight:600;"><i class="fa-solid fa-file-invoice-dollar"></i> Reportar Pago</button>
                    </div>
                </div>
            `;
        });
    };

    const modalPago = document.getElementById('modal-pago');
    const inputUsd = document.getElementById('pago-monto-usd');
    const inputBs = document.getElementById('pago-monto-bs');
    const inputTasaManual = document.getElementById('pago-tasa-manual');
    const selectMetodo = document.getElementById('pago-metodo');
    const contenedorRef = document.getElementById('contenedor-referencia');
    const inputRef = document.getElementById('pago-referencia');
    const labelRef = document.getElementById('label-referencia');

    window.abrirModalPago = (id, nombre) => {
        const cliente = clientes.find(c => c.id === id);
        document.getElementById('pago-cliente-id').value = id;
        document.getElementById('pago-cliente-nombre').textContent = nombre;
        
        const hoy = new Date().toISOString().split('T')[0];
        document.getElementById('pago-fecha-reporte').value = hoy;
        document.getElementById('pago-fecha-real').value = hoy;
        
        let cuotaMensual = 10;
        if (cliente) {
            const montoFunerario = (cliente.numeroAsociado == '1974') ? 10 : 5;
            const baseFunerario = (cliente.tieneFunerario !== false) ? montoFunerario : 0;
            const baseProteccion = (cliente.tieneFunerario !== false) ? (cliente.tieneCremacion ? 7 : 2) : 2;
            cuotaMensual = baseFunerario + 2 + baseProteccion + 1;
        }

        const inputMeses = document.getElementById('pago-meses');
        if(inputMeses) {
            inputMeses.value = 1;
            inputMeses.setAttribute('data-cuota', cuotaMensual);
        }
        
        if(inputUsd) inputUsd.value = cuotaMensual;
        if(inputBs) inputBs.value = '';
        if(inputTasaManual) inputTasaManual.value = '';
        if(inputRef) inputRef.value = '';
        if(document.getElementById('pago-factura')) document.getElementById('pago-factura').value = '';
        
        actualizarCamposMetodo('pago_movil');
        if(modalPago) modalPago.style.display = 'flex';
    };

    document.getElementById('pago-meses')?.addEventListener('input', (e) => {
        const meses = parseInt(e.target.value) || 1;
        const cuota = parseFloat(e.target.getAttribute('data-cuota')) || 10;
        if (inputUsd) {
            inputUsd.value = (cuota * meses).toFixed(2);
            const tasa = parseFloat(inputTasaManual.value) || 0;
            if (tasa > 0 && inputBs) inputBs.value = (parseFloat(inputUsd.value) * tasa).toFixed(2);
        }
    });

    function actualizarCamposMetodo(metodo) {
        if (metodo === 'efectivo') {
            contenedorRef.style.display = 'none';
            inputRef.removeAttribute('required');
        } else {
            contenedorRef.style.display = 'block';
            inputRef.setAttribute('required', 'true');
            if (metodo === 'pago_movil') {
                labelRef.textContent = 'Últimos 4 dígitos de Referencia';
                inputRef.placeholder = 'Ej: 4582';
                inputRef.setAttribute('maxlength', '4');
            } else {
                labelRef.textContent = 'Número Completo de Referencia';
                inputRef.placeholder = 'Ej: 000123456789';
                inputRef.removeAttribute('maxlength');
            }
        }
    }

    if(selectMetodo) selectMetodo.addEventListener('change', (e) => actualizarCamposMetodo(e.target.value));

    if(inputTasaManual) {
        inputTasaManual.addEventListener('input', () => {
            if (inputUsd.value) inputBs.value = parseFloat((parseFloat(inputUsd.value) * parseFloat(inputTasaManual.value)).toFixed(6));
        });
    }

    if(inputUsd) {
        inputUsd.addEventListener('input', () => {
            const tasa = parseFloat(inputTasaManual.value) || 0;
            if (tasa > 0) inputBs.value = parseFloat((parseFloat(inputUsd.value) * tasa).toFixed(6));
        });
    }

    if(inputBs) {
        inputBs.addEventListener('input', () => {
            const tasa = parseFloat(inputTasaManual.value) || 0;
            if (tasa > 0) inputUsd.value = parseFloat((parseFloat(inputBs.value) / tasa).toFixed(6));
        });
    }

    document.getElementById('cerrar-modal-pago')?.addEventListener('click', () => { 
        if(modalPago) modalPago.style.display = 'none'; 
    });

    // === GUARDADO INDIVIDUAL DE PAGO EN REVISIÓN ===
    document.getElementById('form-pago')?.addEventListener('submit', async (e) => {
        e.preventDefault();

        const btnSubmit = e.target.querySelector('button[type="submit"]');
        const originalText = btnSubmit.innerHTML;

        const id = parseInt(document.getElementById('pago-cliente-id').value);
        const montoFinalUSD = parseFloat(inputUsd.value) || 0;
        const tasaManualSeleccionada = parseFloat(inputTasaManual.value) || 0;
        const fechaReporte = document.getElementById('pago-fecha-reporte').value;
        const fechaReal = document.getElementById('pago-fecha-real').value;
        const meses = parseInt(document.getElementById('pago-meses').value) || 1;
        const metodo = selectMetodo.value;
        const referencia = metodo === 'efectivo' ? 'N/A' : inputRef.value.trim();
        const numeroFactura = document.getElementById('pago-factura').value.trim();

        if (tasaManualSeleccionada <= 0) {
            mostrarToast("Error", "Ingresa una tasa válida mayor a 0.");
            return;
        }

        const cliente = clientes.find(c => c.id === id);
        if (cliente && montoFinalUSD > 0) {
            
            btnSubmit.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Guardando...';
            btnSubmit.disabled = true;

            try {
                const idPagoNuevo = Date.now();
                const tieneFunerario = cliente.tieneFunerario !== false;
                const montoFunerario = (cliente.numeroAsociado == '1974') ? 10 : 5;
                const funerarioUSD = tieneFunerario ? (montoFunerario * meses) : 0;
                const adminUSD = 2 * meses;
                const proteccionUSD = tieneFunerario ? ((cliente.tieneCremacion ? 7 : 2) * meses) : 0;
                const ahorrosUSD = Math.max(0, montoFinalUSD - funerarioUSD - adminUSD - proteccionUSD);

                await colPagos.doc(String(idPagoNuevo)).set({
                    idPago: idPagoNuevo,
                    clienteId: cliente.id,
                    clienteNombre: cliente.nombre,
                    cedula: cliente.cedula,
                    numeroAsociado: cliente.numeroAsociado || '',
                    tieneFunerario: tieneFunerario,
                    tieneCremacion: cliente.tieneCremacion === true,
                    numeroFactura: numeroFactura || 'S/N',
                    fechaPagoReporte: fechaReporte,
                    fechaPagoReal: fechaReal,
                    meses: meses,
                    metodo: metodo,
                    referencia: referencia,
                    montoTotalUSD: montoFinalUSD,
                    funerarioUSD: funerarioUSD,
                    adminUSD: adminUSD,
                    proteccionUSD: proteccionUSD,
                    ahorrosUSD: ahorrosUSD,
                    tasaManual: tasaManualSeleccionada,
                    estado: 'revision'
                });
                
                if(modalPago) modalPago.style.display = 'none';
                mostrarToast("¡Pago Reportado!", "Se guardó en la nube y se envió a revisión.");
                e.target.reset();

            } catch (error) {
                console.error(error);
                mostrarToast("❌ Error", "No se pudo registrar el pago.");
            } finally {
                btnSubmit.innerHTML = originalText;
                btnSubmit.disabled = false;
            }
        }
    });

    const modalClienteSec = document.getElementById('modal-cliente-sec');
    const formClienteSec = document.getElementById('form-cliente-sec');

    document.getElementById('btn-agregar-cliente-sec')?.addEventListener('click', () => {
        if(formClienteSec) formClienteSec.reset();
        document.getElementById('cli-funerario').value = 'si';
        document.getElementById('cli-cremacion').value = 'no';
        const inputFecha = document.getElementById('cli-vence');
        if (inputFecha) {
            inputFecha.value = new Date(Date.now() + (28 * 24 * 60 * 60 * 1000)).toISOString().split('T')[0];
        }
        if(modalClienteSec) modalClienteSec.style.display = 'flex';
    });

    document.getElementById('cerrar-modal-cliente-sec')?.addEventListener('click', () => {
        if(modalClienteSec) modalClienteSec.style.display = 'none';
    });

    if(formClienteSec) {
        formClienteSec.addEventListener('submit', async (e) => {
            e.preventDefault();

            const btnSubmit = e.target.querySelector('button[type="submit"]');
            const originalText = btnSubmit.innerHTML;
            btnSubmit.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Guardando...';
            btnSubmit.disabled = true;

            try {
                const fechaInput = document.getElementById('cli-vence').value;
                let timestampVencimiento = fechaInput ? new Date(`${fechaInput}T23:59:59`).getTime() : Date.now() + (28 * 86400000);
                const nuevoId = Date.now();

                await colAfiliados.doc(String(nuevoId)).set({
                    id: nuevoId,
                    nombre: document.getElementById('cli-nombre').value.trim(),
                    cedula: document.getElementById('cli-cedula').value.trim(),
                    numeroAsociado: document.getElementById('cli-asociado').value.trim(),
                    contrato: document.getElementById('cli-contrato').value.trim(),
                    telefono: document.getElementById('cli-telefono').value.trim(),
                    tieneFunerario: document.getElementById('cli-funerario').value === 'si',
                    tieneCremacion: document.getElementById('cli-cremacion').value === 'si',
                    fechaVencimiento: timestampVencimiento,
                    estado: 'aldia',
                    montoPendiente: 0
                });

                formClienteSec.reset();
                if(modalClienteSec) modalClienteSec.style.display = 'none';
                mostrarToast("¡Afiliado Creado!", "Se ha guardado en el servidor principal.");

            } catch(error) {
                console.error(error);
                mostrarToast("❌ Error", "Falló el guardado. Inténtalo de nuevo.");
            } finally {
                btnSubmit.innerHTML = originalText;
                btnSubmit.disabled = false;
            }
        });
    }

    document.getElementById('buscador-clientes')?.addEventListener('input', (e) => renderizarClientes(e.target.value));
    escucharNubeEnTiempoReal();
});