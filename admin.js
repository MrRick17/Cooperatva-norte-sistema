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

const formatoMoneda = (monto) => {
    return parseFloat(monto || 0).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

document.addEventListener('DOMContentLoaded', () => {
    
    window.mostrarToast = (titulo, mensaje) => {
        const toast = document.getElementById('toast-notificacion');
        if(!toast) return;
        document.getElementById('toast-titulo').textContent = titulo;
        document.getElementById('toast-mensaje').textContent = mensaje;
        toast.classList.add('mostrar');
        setTimeout(() => toast.classList.remove('mostrar'), 4000);
    };

    const navItems = document.querySelectorAll('.nav-item[data-vista]');
    const vistas = document.querySelectorAll('.vista-seccion');

    navItems.forEach(item => {
        item.addEventListener('click', (e) => {
            e.preventDefault();
            navItems.forEach(nav => nav.classList.remove('active'));
            item.classList.add('active');
            
            const destino = item.getAttribute('data-vista');
            vistas.forEach(v => v.style.display = 'none');
            const vistaDestino = document.getElementById(`vista-${destino}`);
            if(vistaDestino) vistaDestino.style.display = 'block';

            if (destino === 'contabilidad') renderizarContabilidad();
            else if (destino === 'caja') renderizarCajaYBancos();
            else if (destino === 'colecta') renderizarColecta();
        });
    });

    // Referencias a las colecciones independientes
    const refDirectorio = db.collection("cooperativa").doc("directorio");
    const colAfiliados = refDirectorio.collection("afiliados");
    const colPagos = refDirectorio.collection("pagos");
    const refFinanzas = db.collection("cooperativa").doc("finanzas");

    let clientes = [];
    let pagosAprobados = [];
    let pagosEnRevision = [];
    
    let saldosInicialesBs = {}; 
    let historialDepositos = [];
    let historialColectas = [];

    // =========================================================
    // MIGRACIÓN AUTOMÁTICA (De documento único a subcolecciones)
    // =========================================================
    async function verificarYMigrarDatosAntiguos() {
        try {
            const docSnap = await refDirectorio.get();
            if (!docSnap.exists) return;

            const data = docSnap.data();
            if (data.migradoV2 === true) return;

            const viejosClientes = data.listaAfiliados || [];
            const viejosPagos = data.historialPagos || [];

            if (viejosClientes.length === 0 && viejosPagos.length === 0) {
                await refDirectorio.set({ migradoV2: true }, { merge: true });
                return;
            }

            const batch = db.batch();

            viejosClientes.forEach(c => {
                const clienteLimpio = { ...c };
                
                if (c.estado === 'revision' && c.montoPendiente > 0) {
                    const idPagoRev = Date.now() + Math.floor(Math.random() * 10000);
                    const meses = parseInt(c.mesesReportados || 1);
                    const monto = parseFloat(c.montoPendiente || 0);
                    const tieneFunerario = c.tieneFunerario !== false;
                    const montoFunerario = (c.numeroAsociado == '1974') ? 10 : 5;
                    const funerarioUSD = tieneFunerario ? (montoFunerario * meses) : 0;
                    const adminUSD = 2 * meses;
                    const proteccionUSD = tieneFunerario ? ((c.tieneCremacion ? 7 : 2) * meses) : 0;
                    const ahorrosUSD = Math.max(0, monto - funerarioUSD - adminUSD - proteccionUSD);

                    const pagoRevRef = colPagos.doc(String(idPagoRev));
                    batch.set(pagoRevRef, {
                        idPago: idPagoRev,
                        clienteId: c.id,
                        clienteNombre: c.nombre || '',
                        cedula: c.cedula || '',
                        numeroAsociado: c.numeroAsociado || '',
                        tieneFunerario: tieneFunerario,
                        tieneCremacion: c.tieneCremacion === true,
                        numeroFactura: c.numeroFactura || 'S/N',
                        fechaPagoReporte: c.fechaPagoReporte || c.fechaPagoReal || new Date().toISOString().split('T')[0],
                        fechaPagoReal: c.fechaPagoReal || c.fechaPagoReporte || new Date().toISOString().split('T')[0],
                        meses: meses,
                        metodo: c.metodoPagoReporte || 'efectivo',
                        referencia: c.referenciaReporte || 'N/A',
                        montoTotalUSD: monto,
                        funerarioUSD: funerarioUSD,
                        adminUSD: adminUSD,
                        proteccionUSD: proteccionUSD,
                        ahorrosUSD: ahorrosUSD,
                        tasaManual: parseFloat(c.tasaReporte || 1),
                        estado: 'revision'
                    });

                    clienteLimpio.estado = 'aldia';
                    clienteLimpio.montoPendiente = 0;
                }

                const afRef = colAfiliados.doc(String(c.id));
                batch.set(afRef, clienteLimpio);
            });

            viejosPagos.forEach(p => {
                const pId = p.idPago || (Date.now() + Math.floor(Math.random() * 10000));
                const pagoRef = colPagos.doc(String(pId));
                batch.set(pagoRef, {
                    ...p,
                    idPago: pId,
                    estado: 'aprobado'
                });
            });

            batch.set(refDirectorio, { migradoV2: true }, { merge: true });
            await batch.commit();
            mostrarToast("Sistema Actualizado", "Tus datos anteriores se migraron de forma segura.");
        } catch (err) {
            console.error("Error durante la migración:", err);
        }
    }

    // =========================================================
    // ESCUCHAS EN TIEMPO REAL
    // =========================================================
    function escucharFinanzasEnTiempoReal() {
        refFinanzas.onSnapshot(async (docSnap) => {
            if (docSnap.exists) {
                const data = docSnap.data();
                saldosInicialesBs = data.saldosInicialesBs || {};
                historialDepositos = data.historialDepositos || [];
                historialColectas = data.historialColectas || [];
                actualizarPantalla();
            } else {
                try {
                    const viejo = await refDirectorio.get();
                    const d = viejo.exists ? viejo.data() : {};
                    let saldos = d.saldosInicialesBs || {};
                    if (d.efectivoAnteriorBs !== undefined && Object.keys(saldos).length === 0) {
                        saldos[new Date().toISOString().slice(0, 7)] = d.efectivoAnteriorBs;
                    }
                    await refFinanzas.set({
                        saldosInicialesBs: saldos,
                        historialDepositos: d.historialDepositos || [],
                        historialColectas: []
                    });
                } catch (err) {
                    console.error("Error creando documento de finanzas:", err);
                }
            }
        }, (error) => {
            console.error("Error Firestore (finanzas):", error);
        });
    }

    async function guardarFinanzas() {
        await refFinanzas.set({
            saldosInicialesBs: saldosInicialesBs,
            historialDepositos: historialDepositos,
            historialColectas: historialColectas
        });
    }

    function escucharNubeEnTiempoReal() {
        let afiliadosCargados = false;
        let pagosCargados = false;

        const ocultarLoaderSiListo = () => {
            if (afiliadosCargados && pagosCargados) {
                const loader = document.getElementById('global-loader');
                if (loader) loader.classList.add('oculto');
            }
        };

        colAfiliados.onSnapshot((snapshot) => {
            clientes = snapshot.docs.map(doc => doc.data());
            afiliadosCargados = true;
            actualizarPantalla();
            ocultarLoaderSiListo();
        }, (error) => {
            console.error("Error leyendo afiliados:", error);
            mostrarToast("❌ Error", "No se pudieron cargar los afiliados.");
        });

        colPagos.onSnapshot((snapshot) => {
            const todosLosPagos = snapshot.docs.map(doc => doc.data());
            pagosEnRevision = todosLosPagos.filter(p => p.estado === 'revision');
            pagosAprobados = todosLosPagos.filter(p => p.estado !== 'revision');
            pagosCargados = true;
            actualizarPantalla();
            ocultarLoaderSiListo();
        }, (error) => {
            console.error("Error leyendo pagos:", error);
            mostrarToast("❌ Error", "No se pudieron cargar los pagos.");
        });
    }

    const actualizarPantalla = () => {
        const hoy = new Date();
        const inicioDeMesActual = new Date(hoy.getFullYear(), hoy.getMonth(), 1).getTime();

        clientes.forEach(c => {
            const tienePagoEnRevision = pagosEnRevision.some(p => p.clienteId == c.id || p.cedula === c.cedula);
            if (tienePagoEnRevision) {
                c.estadoVisual = 'revision';
            } else if (c.fechaVencimiento < inicioDeMesActual) {
                c.estadoVisual = 'atrasado';
                if (c.estado !== 'atrasado') {
                    c.estado = 'atrasado';
                    colAfiliados.doc(String(c.id)).update({ estado: 'atrasado' }).catch(() => {});
                }
            } else {
                c.estadoVisual = 'aldia';
                if (c.estado !== 'aldia') {
                    c.estado = 'aldia';
                    colAfiliados.doc(String(c.id)).update({ estado: 'aldia' }).catch(() => {});
                }
            }
        });

        const hoyMes = new Date().toISOString().slice(0, 7); 
        let ingresosTotalesBsMesActual = 0;

        pagosAprobados.forEach(p => {
            const fechaPago = p.fechaPagoReal || p.fechaPagoReporte;
            if (fechaPago && fechaPago.startsWith(hoyMes)) {
                ingresosTotalesBsMesActual += (p.montoTotalUSD * (p.tasaManual || 1));
            }
        });
        
        const kpiIngresos = document.getElementById('kpi-ingresos');
        if (kpiIngresos) kpiIngresos.innerHTML = `<div style="font-size: 1.8rem; font-weight: 800; color: #1F2937;">${formatoMoneda(ingresosTotalesBsMesActual)} Bs</div>`;

        if (document.getElementById('kpi-revisiones')) document.getElementById('kpi-revisiones').textContent = pagosEnRevision.length;
        if (document.getElementById('kpi-afiliados')) document.getElementById('kpi-afiliados').textContent = clientes.length;

        renderizarRevisiones(pagosEnRevision);
        const buscadorAdmin = document.getElementById('buscador-admin-clientes');
        renderizarDirectorio(buscadorAdmin ? buscadorAdmin.value : '');
        renderizarContabilidad();
        renderizarCajaYBancos();
        renderizarColecta();
    };

    // =========================================================
    // VISTA: PAGOS EN REVISIÓN
    // =========================================================
    const renderizarRevisiones = (listaPagos) => {
        const grid = document.getElementById('grid-admin-revisiones');
        if(!grid) return;
        grid.innerHTML = '';
        
        if(listaPagos.length === 0) {
            grid.innerHTML = '<p style="color:#6B7280; grid-column:1/-1;">No hay pagos pendientes por revisar.</p>';
            return;
        }

        const listaOrdenada = [...listaPagos].sort((a, b) => (parseInt(a.numeroFactura) || 0) - (parseInt(b.numeroFactura) || 0));

        listaOrdenada.forEach(p => {
            const metodoTexto = p.metodo === 'pago_movil' ? 'Pago Móvil' : (p.metodo === 'transferencia' ? 'Transferencia' : 'Efectivo');
            grid.innerHTML += `
                <div class="cliente-card card-revision">
                    <h3 style="margin:0; font-size:1.1rem;">${p.clienteNombre}</h3>
                    <p style="margin:4px 0; font-size:0.85rem; color:#4B5563;">C.I: ${p.cedula} | Monto: <strong style="color:#006412;">$${formatoMoneda(p.montoTotalUSD)}</strong></p>
                    <p style="margin:2px 0; font-size:0.8rem; color:#6B7280;"><i class="fa-solid fa-calendar-check"></i> Pago Realizado: <strong>${p.fechaPagoReal || 'N/A'}</strong></p>
                    <p style="margin:2px 0; font-size:0.8rem; color:#6B7280;"><i class="fa-solid fa-receipt"></i> ${metodoTexto}: <strong>${p.referencia || 'N/A'}</strong></p>
                    <p style="margin:2px 0; font-size:0.8rem; color:#1F2937;"><i class="fa-solid fa-file-invoice"></i> Factura: <strong>#${p.numeroFactura || 'S/N'}</strong></p>
                    <div style="display:flex; gap:8px; margin-top:10px;">
                        <button class="btn-accion-cliente" onclick="verDetallesPago(${p.idPago})" style="background:#3B82F6; color:white; border:none; flex:1;"><i class="fa-solid fa-eye"></i> Detalles</button>
                        <button id="btn-aprobar-${p.idPago}" class="btn-accion-cliente" onclick="aprobarPago(${p.idPago}, this)" style="background:#006412; color:white; border:none; flex:1;"><i class="fa-solid fa-check"></i> Aprobar</button>
                        <button onclick="rechazarPagoRevision(${p.idPago})" style="background:#EF4444; color:white; border:none; padding: 0 12px; border-radius: 10px; cursor:pointer;" title="Eliminar reporte"><i class="fa-solid fa-trash"></i></button>
                    </div>
                </div>
            `;
        });
    };

    window.verDetallesPago = (idPago) => {
        const p = pagosEnRevision.find(item => item.idPago === idPago);
        if (!p) return;

        const meses = p.meses || 1;
        const total = p.montoTotalUSD || 0;
        const tasa = p.tasaManual || 0;
        const cliente = clientes.find(c => c.id == p.clienteId || c.cedula === p.cedula);
        const tieneFunerario = cliente ? (cliente.tieneFunerario !== false) : (p.tieneFunerario !== false);
        const tieneCremacion = cliente ? (cliente.tieneCremacion === true) : (p.tieneCremacion === true);
        const numAsociado = cliente ? cliente.numeroAsociado : p.numeroAsociado;
        const montoFunerario = (numAsociado == '1974') ? 10 : 5;

        const funerarioUSD = tieneFunerario ? (montoFunerario * meses) : 0;
        const adminUSD = 2 * meses;
        const proteccionUSD = tieneFunerario ? ((tieneCremacion ? 7 : 2) * meses) : 0;
        const ahorrosUSD = Math.max(0, total - funerarioUSD - adminUSD - proteccionUSD);
        
        const html = `
            <p><strong>Cliente:</strong> ${p.clienteNombre}</p>
            <p><strong>Fecha del Pago:</strong> ${p.fechaPagoReal || 'N/A'}</p>
            <p><strong>N° Factura:</strong> ${p.numeroFactura || 'N/A'}</p>
            <p><strong>Meses Pagados:</strong> ${meses}</p>
            <p><strong>Tasa Usada (Manual):</strong> ${formatoMoneda(tasa)} Bs/$</p>
            <p><strong>Aporte Funerario ($${formatoMoneda(montoFunerario)}):</strong> ${tieneFunerario ? 'Sí' : 'No'}</p>
            <p><strong>Incluye Cremación ($7,00):</strong> ${tieneCremacion ? 'Sí' : 'No'}</p>
            <hr style="margin: 10px 0; border: 0; border-top: 1px solid #E5E7EB;">
            <p style="color:#3B82F6;"><strong>Aporte Funerario:</strong> ${formatoMoneda(funerarioUSD * tasa)} Bs</p>
            <p style="color:#F59E0B;"><strong>Aporte Admin:</strong> ${formatoMoneda(adminUSD * tasa)} Bs</p>
            <p style="color:#EF4444;"><strong>Protección Social:</strong> ${formatoMoneda(proteccionUSD * tasa)} Bs</p>
            <p style="color:#10B981;"><strong>Ahorros Restante:</strong> ${formatoMoneda(ahorrosUSD * tasa)} Bs</p>
            <hr style="margin: 10px 0; border: 0; border-top: 1px solid #E5E7EB;">
            <p style="font-size: 1.05rem; font-weight: bold; color: #006412;">Total Pago: ${formatoMoneda(total * tasa)} Bs</p>
        `;

        document.getElementById('contenido-detalles-modal').innerHTML = html;
        document.getElementById('modal-detalles-pago').style.display = 'flex';
    };

    document.getElementById('cerrar-modal-detalles')?.addEventListener('click', () => {
        document.getElementById('modal-detalles-pago').style.display = 'none';
    });

    window.aprobarPago = async (idPago, botonElemento) => {
        const pago = pagosEnRevision.find(p => p.idPago === idPago);
        if (!pago) return;

        const textoOriginal = botonElemento.innerHTML;
        botonElemento.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Guardando...';
        botonElemento.disabled = true;

        try {
            const cliente = clientes.find(c => c.id == pago.clienteId || c.cedula === pago.cedula);
            const montoReportado = parseFloat(pago.montoTotalUSD || 0);
            const meses = parseInt(pago.meses || 1);
            const tieneFunerario = cliente ? (cliente.tieneFunerario !== false) : (pago.tieneFunerario !== false);
            const tieneCremacion = cliente ? (cliente.tieneCremacion === true) : (pago.tieneCremacion === true);
            const numAsociado = cliente ? cliente.numeroAsociado : pago.numeroAsociado;
            const montoFunerario = (numAsociado == '1974') ? 10 : 5;

            const funerarioUSD = tieneFunerario ? (montoFunerario * meses) : 0;
            const adminUSD = 2 * meses;
            const proteccionUSD = tieneFunerario ? ((tieneCremacion ? 7 : 2) * meses) : 0;
            const ahorrosUSD = Math.max(0, montoReportado - funerarioUSD - adminUSD - proteccionUSD);

            const batch = db.batch();

            const pagoRef = colPagos.doc(String(idPago));
            batch.update(pagoRef, {
                estado: 'aprobado',
                funerarioUSD: funerarioUSD,
                adminUSD: adminUSD,
                proteccionUSD: proteccionUSD,
                ahorrosUSD: ahorrosUSD
            });

            if (cliente) {
                const baseTime = cliente.fechaVencimiento || Date.now();
                const nuevoVencimiento = baseTime + (meses * 28 * 24 * 60 * 60 * 1000);
                const afRef = colAfiliados.doc(String(cliente.id));
                batch.update(afRef, {
                    estado: 'aldia',
                    montoPendiente: 0,
                    montoAprobadoHistorial: (cliente.montoAprobadoHistorial || 0) + montoReportado,
                    fechaVencimiento: nuevoVencimiento
                });
            }

            await batch.commit();
            mostrarToast("¡Pago Aprobado!", "Contabilidad actualizada en la nube.");
        } catch (error) {
            console.error(error);
            mostrarToast("❌ Error", "No se pudo aprobar el pago.");
            botonElemento.innerHTML = textoOriginal;
            botonElemento.disabled = false;
        }
    };

    window.rechazarPagoRevision = async (idPago) => {
        if (confirm("¿Seguro de que deseas eliminar este reporte en revisión?")) {
            try {
                await colPagos.doc(String(idPago)).delete();
                mostrarToast("Reporte Eliminado", "El pago en revisión fue descartado.");
            } catch (error) {
                console.error(error);
                mostrarToast("❌ Error", "No se pudo eliminar el reporte.");
            }
        }
    };

    // =========================================================
    // FUNCIONES AUXILIARES PARA MESES
    // =========================================================
    const obtenerMesesDisponibles = () => {
        const mesesSet = new Set();
        const hoyMes = new Date().toISOString().slice(0, 7);
        mesesSet.add(hoyMes);

        pagosAprobados.forEach(p => {
            if (p.fechaPagoReal) mesesSet.add(p.fechaPagoReal.slice(0, 7));
        });
        historialDepositos.forEach(d => {
            if (d.fecha) mesesSet.add(d.fecha.slice(0, 7));
        });
        historialColectas.forEach(c => {
            if (c.fecha) mesesSet.add(c.fecha.slice(0, 7));
        });

        return Array.from(mesesSet).sort().reverse();
    };

    const poblarSelectMes = (idSelect) => {
        const selectElement = document.getElementById(idSelect);
        if (!selectElement) return;

        const mesesOrdenados = obtenerMesesDisponibles();
        const valorPrevio = selectElement.value;
        
        selectElement.innerHTML = '';
        mesesOrdenados.forEach(m => {
            const [y, mesNum] = m.split('-');
            const fechaObj = new Date(y, mesNum - 1, 1);
            selectElement.innerHTML += `<option value="${m}">${fechaObj.toLocaleString('es-ES', { month: 'long', year: 'numeric' }).toUpperCase()}</option>`;
        });

        if (valorPrevio && mesesOrdenados.includes(valorPrevio)) {
            selectElement.value = valorPrevio;
        }
        return selectElement.value || new Date().toISOString().slice(0, 7);
    };

    // =========================================================
    // VISTA: CONTABILIDAD MENSUAL
    // =========================================================
    const renderizarContabilidad = () => {
        const tabla = document.getElementById('tabla-historial-contabilidad');
        if (!tabla) return;
        
        const mesSeleccionado = poblarSelectMes('filtro-mes-contabilidad');

        const pagosFiltrados = pagosAprobados.filter(p => {
            const f = p.fechaPagoReal || p.fechaPagoReporte;
            return f && f.startsWith(mesSeleccionado);
        });

        pagosFiltrados.sort((a, b) => (parseInt(a.numeroFactura) || 0) - (parseInt(b.numeroFactura) || 0));

        let totFunerarioBs = 0, totAdminBs = 0, totProteccionBs = 0, totAhorrosBs = 0, totGeneralBs = 0;
        let totPMovilBs = 0, totTransfBs = 0, totEfectivoBs = 0;

        tabla.innerHTML = '';

        if (pagosFiltrados.length === 0) {
            tabla.innerHTML = `<tr><td colspan="9" style="text-align:center; padding:15px; color:#6B7280;">No hay pagos registrados en este mes.</td></tr>`;
        } else {
            pagosFiltrados.forEach(p => {
                const tasa = p.tasaManual || 1; 
                const totalBs = p.montoTotalUSD * tasa;

                totFunerarioBs += p.funerarioUSD * tasa;
                totAdminBs += p.adminUSD * tasa;
                totProteccionBs += (p.proteccionUSD || 0) * tasa;
                totAhorrosBs += p.ahorrosUSD * tasa;
                totGeneralBs += totalBs;

                if (p.metodo === 'pago_movil') totPMovilBs += totalBs;
                else if (p.metodo === 'transferencia') totTransfBs += totalBs;
                else if (p.metodo === 'efectivo') totEfectivoBs += totalBs;

                const metodoTexto = p.metodo === 'pago_movil' ? 'Pago Móvil' : (p.metodo === 'transferencia' ? 'Transferencia' : 'Efectivo');

                tabla.innerHTML += `
                    <tr style="border-bottom: 1px solid #F3F4F6;">
                        <td style="padding: 10px; font-weight:bold; color:#10B981;">${p.fechaPagoReal || '-'}</td>
                        <td style="padding: 10px; font-weight:bold; color:#1F2937;">#${p.numeroFactura || 'S/N'}</td>
                        <td style="padding: 10px;"><strong>${p.clienteNombre}</strong><br><span style="font-size:0.75rem; color:#6B7280;">C.I: ${p.cedula}</span></td>
                        <td style="padding: 10px;">${metodoTexto}<br><span style="font-size:0.75rem; color:#6B7280;">Ref: ${p.referencia}</span></td>
                        <td style="padding: 10px; color:#3B82F6;">${formatoMoneda(p.funerarioUSD * tasa)} Bs</td>
                        <td style="padding: 10px; color:#F59E0B;">${formatoMoneda(p.adminUSD * tasa)} Bs</td>
                        <td style="padding: 10px; color:#EF4444;">${formatoMoneda((p.proteccionUSD || 0) * tasa)} Bs</td>
                        <td style="padding: 10px; color:#10B981;">${formatoMoneda(p.ahorrosUSD * tasa)} Bs</td>
                        <td style="padding: 10px; font-weight:bold; color:#006412; display: flex; justify-content: space-between; align-items: center; gap: 8px;">
                        ${formatoMoneda(totalBs)} Bs
                        <div style="display: flex; gap: 10px;">
                            <button onclick="abrirModalEditarPago(${p.idPago})" style="background:none; border:none; color:#F59E0B; cursor:pointer; font-size:1.1rem;" title="Editar Pago"><i class="fa-solid fa-pen-to-square"></i></button>
                            <button onclick="eliminarPagoHistorial(${p.idPago})" style="background:none; border:none; color:#EF4444; cursor:pointer; font-size:1.1rem;" title="Eliminar Pago"><i class="fa-solid fa-trash"></i></button>
                        </div>
                    </td>
                    </tr>
                `;
            });
        }

        document.getElementById('kpi-cont-total').textContent = `${formatoMoneda(totGeneralBs)} Bs`;
        document.getElementById('kpi-cont-funerario').textContent = `${formatoMoneda(totFunerarioBs)} Bs`;
        document.getElementById('kpi-cont-admin').textContent = `${formatoMoneda(totAdminBs)} Bs`;
        document.getElementById('kpi-cont-proteccion').textContent = `${formatoMoneda(totProteccionBs)} Bs`;
        document.getElementById('kpi-cont-ahorros').textContent = `${formatoMoneda(totAhorrosBs)} Bs`;
        document.getElementById('kpi-cont-pmovil').textContent = `${formatoMoneda(totPMovilBs)} Bs`;
        document.getElementById('kpi-cont-transf').textContent = `${formatoMoneda(totTransfBs)} Bs`;
        document.getElementById('kpi-cont-efectivo').textContent = `${formatoMoneda(totEfectivoBs)} Bs`;

        const colectaMesBs = historialColectas
            .filter(c => c.fecha && c.fecha.startsWith(mesSeleccionado))
            .reduce((acc, c) => acc + (parseFloat(c.monto) || 0), 0);
        document.getElementById('kpi-cont-transf-colecta').textContent = `${formatoMoneda(totTransfBs + colectaMesBs)} Bs`;
        document.getElementById('kpi-cont-colecta').textContent = `Colecta: ${formatoMoneda(colectaMesBs)} Bs`;
    };

    document.getElementById('filtro-mes-contabilidad')?.addEventListener('change', renderizarContabilidad);

    // =========================================================
    // VISTA: CAJA Y BANCOS
    // =========================================================
    const renderizarCajaYBancos = () => {
        const vistaCaja = document.getElementById('vista-caja');
        if (!vistaCaja || vistaCaja.style.display === 'none') return;

        const mesSeleccionado = poblarSelectMes('filtro-mes-caja');
        const saldoInicial = saldosInicialesBs[mesSeleccionado] || 0;

        let totalEfectivoIngresado = 0;
        pagosAprobados.forEach(p => {
            const f = p.fechaPagoReal || p.fechaPagoReporte;
            if (f && f.startsWith(mesSeleccionado) && p.metodo === 'efectivo') {
                totalEfectivoIngresado += (p.montoTotalUSD * (p.tasaManual || 1));
            }
        });

        let totalDepositado = 0;
        const depositosDelMes = historialDepositos.filter(d => d.fecha && d.fecha.startsWith(mesSeleccionado));
        depositosDelMes.forEach(dep => {
            totalDepositado += parseFloat(dep.monto);
        });

        const efectivoPendiente = saldoInicial + totalEfectivoIngresado - totalDepositado;

        document.getElementById('kpi-caja-anterior').textContent = `${formatoMoneda(saldoInicial)} Bs`;
        document.getElementById('kpi-caja-ingresos-efectivo').textContent = `${formatoMoneda(totalEfectivoIngresado)} Bs`;
        document.getElementById('kpi-caja-depositos').textContent = `${formatoMoneda(totalDepositado)} Bs`;
        document.getElementById('kpi-caja-pendiente').textContent = `${formatoMoneda(efectivoPendiente)} Bs`;

        const tablaDepositos = document.getElementById('tabla-historial-depositos');
        tablaDepositos.innerHTML = '';
        const depositosOrdenados = [...depositosDelMes].sort((a, b) => b.id - a.id);
        
        if (depositosOrdenados.length === 0) {
            tablaDepositos.innerHTML = `<tr><td colspan="4" style="text-align:center; padding:15px; color:#6B7280;">Aún no has registrado depósitos este mes.</td></tr>`;
        } else {
            depositosOrdenados.forEach(dep => {
                const f = new Date(dep.id);
                const fechaMostrar = dep.fecha || f.toLocaleDateString('es-ES'); 
                tablaDepositos.innerHTML += `
                    <tr style="border-bottom: 1px solid #F3F4F6;">
                        <td style="padding: 10px; font-weight:bold; color:#10B981;">${fechaMostrar}</td>
                        <td style="padding: 10px; color:#4B5563;">${dep.referencia}</td>
                        <td style="padding: 10px; font-weight:bold; color:#1F2937;">${formatoMoneda(dep.monto)} Bs</td>
                        <td style="padding: 10px; text-align: right;">
                            <button onclick="eliminarDeposito(${dep.id})" style="background:none; border:none; color:#EF4444; cursor:pointer; font-size:1.1rem;"><i class="fa-solid fa-trash"></i></button>
                        </td>
                    </tr>
                `;
            });
        }
    };
    
    document.getElementById('filtro-mes-caja')?.addEventListener('change', renderizarCajaYBancos);

    window.abrirModalSaldoAnterior = () => {
        const mesSeleccionado = document.getElementById('filtro-mes-caja').value;
        const saldoActual = saldosInicialesBs[mesSeleccionado] || 0;
        document.getElementById('input-saldo-anterior').value = saldoActual.toFixed(2);
        document.getElementById('modal-saldo-anterior').style.display = 'flex';
    };
    
    document.getElementById('cerrar-modal-saldo')?.addEventListener('click', () => {
        document.getElementById('modal-saldo-anterior').style.display = 'none';
    });

    document.getElementById('form-saldo-anterior')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btnSubmit = e.target.querySelector('button[type="submit"]');
        const originalText = btnSubmit.innerHTML;
        btnSubmit.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Guardando...';
        btnSubmit.disabled = true;

        const mesSeleccionado = document.getElementById('filtro-mes-caja').value;
        const saldoBackup = saldosInicialesBs[mesSeleccionado];

        try {
            saldosInicialesBs[mesSeleccionado] = parseFloat(document.getElementById('input-saldo-anterior').value) || 0;
            await guardarFinanzas();
            document.getElementById('modal-saldo-anterior').style.display = 'none';
            mostrarToast("Saldo Actualizado", `Balance inicial guardado para el mes ${mesSeleccionado}.`);
        } catch (error) {
            if (saldoBackup !== undefined) saldosInicialesBs[mesSeleccionado] = saldoBackup;
            else delete saldosInicialesBs[mesSeleccionado];
            mostrarToast("❌ Error", "No se pudo guardar el saldo.");
        } finally {
            btnSubmit.innerHTML = originalText;
            btnSubmit.disabled = false;
        }
    });

    window.abrirModalDeposito = () => {
        document.getElementById('form-deposito').reset();
        document.getElementById('deposito-fecha').value = new Date().toISOString().split('T')[0];
        document.getElementById('modal-deposito').style.display = 'flex';
    };
    document.getElementById('cerrar-modal-deposito')?.addEventListener('click', () => document.getElementById('modal-deposito').style.display = 'none');

    document.getElementById('form-deposito')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btnSubmit = e.target.querySelector('button[type="submit"]');
        const originalText = btnSubmit.innerHTML;
        btnSubmit.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Guardando...';
        btnSubmit.disabled = true;

        try {
            historialDepositos.push({
                id: Date.now(),
                fecha: document.getElementById('deposito-fecha').value,
                monto: parseFloat(document.getElementById('deposito-monto').value) || 0,
                referencia: document.getElementById('deposito-ref').value.trim()
            });
            await guardarFinanzas();
            document.getElementById('modal-deposito').style.display = 'none';
            mostrarToast("Depósito Registrado", "Guardado exitosamente en la nube.");
        } catch (error) {
            historialDepositos.pop();
            mostrarToast("❌ Error", "Fallo al registrar el depósito.");
        } finally {
            btnSubmit.innerHTML = originalText;
            btnSubmit.disabled = false;
        }
    });

    window.eliminarDeposito = async (id) => {
        if (confirm("¿Estás seguro de que deseas eliminar este depósito? El efectivo en caja se recalculará.")) {
            const historialBackup = [...historialDepositos];
            try {
                historialDepositos = historialDepositos.filter(d => d.id !== id);
                await guardarFinanzas();
                mostrarToast("Depósito Eliminado", "Borrado con éxito.");
            } catch(error) {
                historialDepositos = historialBackup;
                mostrarToast("❌ Error", "No se borró.");
            }
        }
    };

    // =========================================================
    // VISTA: COLECTA
    // =========================================================
    const renderizarColecta = () => {
        const vistaColecta = document.getElementById('vista-colecta');
        if (!vistaColecta || vistaColecta.style.display === 'none') return;

        const mesSeleccionado = poblarSelectMes('filtro-mes-colecta');
        const colectasDelMes = historialColectas.filter(c => c.fecha && c.fecha.startsWith(mesSeleccionado));
        const totalColecta = colectasDelMes.reduce((acc, c) => acc + (parseFloat(c.monto) || 0), 0);

        let totalTransferencias = 0;
        pagosAprobados.forEach(p => {
            const f = p.fechaPagoReal || p.fechaPagoReporte;
            if (f && f.startsWith(mesSeleccionado) && p.metodo === 'transferencia') {
                totalTransferencias += (p.montoTotalUSD * (p.tasaManual || 1));
            }
        });

        document.getElementById('kpi-colecta-transf').textContent = `${formatoMoneda(totalTransferencias)} Bs`;
        document.getElementById('kpi-colecta-total').textContent = `${formatoMoneda(totalColecta)} Bs`;
        document.getElementById('kpi-colecta-combinado').textContent = `${formatoMoneda(totalTransferencias + totalColecta)} Bs`;

        const tabla = document.getElementById('tabla-historial-colecta');
        tabla.innerHTML = '';
        const ordenadas = [...colectasDelMes].sort((a, b) => (b.fecha || '').localeCompare(a.fecha || '') || b.id - a.id);

        if (ordenadas.length === 0) {
            tabla.innerHTML = `<tr><td colspan="4" style="text-align:center; padding:15px; color:#6B7280;">Aún no has registrado colectas este mes.</td></tr>`;
        } else {
            ordenadas.forEach(c => {
                tabla.innerHTML += `
                    <tr style="border-bottom: 1px solid #F3F4F6;">
                        <td style="padding: 10px; font-weight:bold; color:#10B981;">${c.fecha || '-'}</td>
                        <td style="padding: 10px; color:#4B5563;">${c.descripcion || 'Colecta'}</td>
                        <td style="padding: 10px; font-weight:bold; color:#1F2937;">${formatoMoneda(c.monto)} Bs</td>
                        <td style="padding: 10px; text-align: right;">
                            <button onclick="eliminarColecta(${c.id})" style="background:none; border:none; color:#EF4444; cursor:pointer; font-size:1.1rem;" title="Eliminar Colecta"><i class="fa-solid fa-trash"></i></button>
                        </td>
                    </tr>
                `;
            });
        }
    };

    document.getElementById('filtro-mes-colecta')?.addEventListener('change', renderizarColecta);

    window.abrirModalColecta = () => {
        document.getElementById('form-colecta').reset();
        document.getElementById('colecta-fecha').value = new Date().toISOString().split('T')[0];
        document.getElementById('modal-colecta').style.display = 'flex';
    };
    document.getElementById('cerrar-modal-colecta')?.addEventListener('click', () => document.getElementById('modal-colecta').style.display = 'none');

    document.getElementById('form-colecta')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const monto = parseFloat(document.getElementById('colecta-monto').value) || 0;
        if (monto <= 0) return mostrarToast("Error", "Ingresa un monto mayor a 0.");

        const btnSubmit = e.target.querySelector('button[type="submit"]');
        const originalText = btnSubmit.innerHTML;
        btnSubmit.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Guardando...';
        btnSubmit.disabled = true;

        try {
            historialColectas.push({
                id: Date.now(),
                fecha: document.getElementById('colecta-fecha').value,
                monto: monto,
                descripcion: document.getElementById('colecta-desc').value.trim()
            });
            await guardarFinanzas();
            document.getElementById('modal-colecta').style.display = 'none';
            mostrarToast("Colecta Registrada", "Se sumó a las transferencias del mes.");
        } catch (error) {
            historialColectas.pop();
            mostrarToast("❌ Error", "Fallo al registrar la colecta.");
        } finally {
            btnSubmit.innerHTML = originalText;
            btnSubmit.disabled = false;
        }
    });

    window.eliminarColecta = async (id) => {
        if (confirm("¿Estás seguro de que deseas eliminar esta colecta? El total combinado se recalculará.")) {
            const colectasBackup = [...historialColectas];
            try {
                historialColectas = historialColectas.filter(c => c.id !== id);
                await guardarFinanzas();
                mostrarToast("Colecta Eliminada", "Borrada con éxito.");
            } catch (error) {
                historialColectas = colectasBackup;
                mostrarToast("❌ Error", "No se borró.");
            }
        }
    };

    // =========================================================
    // VISTA: DIRECTORIO DE AFILIADOS (CON REPORTAR PAGO)
    // =========================================================
    const renderizarDirectorio = (filtro = '') => {
        const grid = document.getElementById('grid-admin-clientes');
        if(!grid) return;
        grid.innerHTML = '';
        
        const filtrados = clientes.filter(c => 
            (c.nombre && c.nombre.toLowerCase().includes(filtro.toLowerCase())) || 
            (c.cedula && c.cedula.toLowerCase().includes(filtro.toLowerCase()))
        );

        if(filtrados.length === 0) {
            grid.innerHTML = '<p style="color:#6B7280; grid-column:1/-1;">No hay afiliados.</p>';
            return;
        }

        filtrados.forEach(c => {
            const est = c.estadoVisual || c.estado;
            let estadoTexto = est === 'aldia' ? 'Al Día' : (est === 'revision' ? 'En Revisión' : 'Atrasado');
            let badgeClass = est === 'aldia' ? 'badge-aldia' : (est === 'revision' ? 'badge-revision' : 'badge-vencida');

            grid.innerHTML += `
                <div class="cliente-card ${est === 'atrasado' ? 'card-alerta' : (est === 'revision' ? 'card-revision' : 'card-ok')}">
                    <div style="display:flex; justify-content:space-between; align-items:flex-start;">
                        <div>
                            <h3 style="margin:0; font-size:1.1rem; color:#1F2937;">${c.nombre}</h3>
                            <p style="margin:2px 0 0 0; font-size:0.8rem; color:#6B7280;">N° Asociado: <strong>${c.numeroAsociado || 'N/A'}</strong> | C.I: ${c.cedula}</p>
                            <p style="margin:2px 0 0 0; font-size:0.8rem; color:#6B7280;"><i class="fa-solid fa-phone" style="font-size:0.75rem;"></i> ${c.telefono || 'N/A'} | Registro Funerario: <strong>${c.contrato || 'N/A'}</strong></p>
                        </div>
                        <div style="display:flex; align-items:center; gap:8px;">
                            <span class="badge ${badgeClass}">${estadoTexto}</span>
                            <button onclick="editarCliente(${c.id})" style="background:none; border:none; color:#3B82F6; cursor:pointer;" title="Editar"><i class="fa-solid fa-pen-to-square"></i></button>
                            <button onclick="confirmarEliminar(${c.id})" style="background:none; border:none; color:#EF4444; cursor:pointer;" title="Eliminar"><i class="fa-solid fa-trash"></i></button>
                        </div>
                    </div>
                    <div class="cliente-servicios" style="background:#F9FAFB; padding:10px; border-radius:8px; margin-top:12px;">
                        <p style="margin:0; font-size:0.82rem;"><i class="fa-solid fa-calendar" style="color:#006412;"></i> Vence: <strong>${new Date(c.fechaVencimiento).toLocaleDateString('es-ES')}</strong></p>
                    </div>
                    <div style="margin-top: 12px;">
                        <button class="btn-accion-cliente" onclick="abrirModalPagoAdmin(${c.id}, '${(c.nombre || '').replace(/'/g, "\\'")}')" style="background:#006412; color:white; border:none; border-radius: 8px; padding: 10px 0; cursor: pointer; font-weight:600;">
                            <i class="fa-solid fa-file-invoice-dollar"></i> Reportar Pago
                        </button>
                    </div>
                </div>
            `;
        });
    };

    document.getElementById('buscador-admin-clientes')?.addEventListener('input', (e) => renderizarDirectorio(e.target.value));

    // =========================================================
    // LÓGICA DEL MODAL REPORTAR PAGO EN ADMIN
    // =========================================================
    const modalPagoAdmin = document.getElementById('modal-pago-admin');
    const adminInputUsd = document.getElementById('admin-pago-monto-usd');
    const adminInputBs = document.getElementById('admin-pago-monto-bs');
    const adminInputTasa = document.getElementById('admin-pago-tasa-manual');
    const adminSelectMetodo = document.getElementById('admin-pago-metodo');
    const adminContenedorRef = document.getElementById('admin-contenedor-referencia');
    const adminInputRef = document.getElementById('admin-pago-referencia');
    const adminLabelRef = document.getElementById('admin-label-referencia');

    window.abrirModalPagoAdmin = (id, nombre) => {
        const cliente = clientes.find(c => c.id == id);
        document.getElementById('admin-pago-cliente-id').value = id;
        document.getElementById('admin-pago-cliente-nombre').textContent = nombre;
        
        const hoy = new Date().toISOString().split('T')[0];
        document.getElementById('admin-pago-fecha-reporte').value = hoy;
        document.getElementById('admin-pago-fecha-real').value = hoy;
        
        let cuotaMensual = 10;
        if (cliente) {
            const montoFunerario = (cliente.numeroAsociado == '1974') ? 10 : 5;
            const baseFunerario = (cliente.tieneFunerario !== false) ? montoFunerario : 0;
            const baseProteccion = (cliente.tieneFunerario !== false) ? (cliente.tieneCremacion ? 7 : 2) : 2;
            cuotaMensual = baseFunerario + 2 + baseProteccion + 1;
        }

        const inputMeses = document.getElementById('admin-pago-meses');
        if (inputMeses) {
            inputMeses.value = 1;
            inputMeses.setAttribute('data-cuota', cuotaMensual);
        }
        
        if (adminInputUsd) adminInputUsd.value = cuotaMensual;
        if (adminInputBs) adminInputBs.value = '';
        if (adminInputTasa) adminInputTasa.value = '';
        if (adminInputRef) adminInputRef.value = '';
        if (document.getElementById('admin-pago-factura')) document.getElementById('admin-pago-factura').value = '';
        if (adminSelectMetodo) adminSelectMetodo.value = 'pago_movil';
        if (document.getElementById('admin-pago-destino')) document.getElementById('admin-pago-destino').value = 'revision';
        
        actualizarCamposMetodoAdmin('pago_movil');
        if (modalPagoAdmin) modalPagoAdmin.style.display = 'flex';
    };

    document.getElementById('admin-pago-meses')?.addEventListener('input', (e) => {
        const meses = parseInt(e.target.value) || 1;
        const cuota = parseFloat(e.target.getAttribute('data-cuota')) || 10;
        if (adminInputUsd) {
            adminInputUsd.value = (cuota * meses).toFixed(2);
            const tasa = parseFloat(adminInputTasa.value) || 0;
            if (tasa > 0 && adminInputBs) adminInputBs.value = (parseFloat(adminInputUsd.value) * tasa).toFixed(2);
        }
    });

    function actualizarCamposMetodoAdmin(metodo) {
        if (metodo === 'efectivo') {
            adminContenedorRef.style.display = 'none';
            adminInputRef.removeAttribute('required');
        } else {
            adminContenedorRef.style.display = 'block';
            adminInputRef.setAttribute('required', 'true');
            if (metodo === 'pago_movil') {
                adminLabelRef.textContent = 'Últimos 4 dígitos de Referencia';
                adminInputRef.placeholder = 'Ej: 4582';
                adminInputRef.setAttribute('maxlength', '4');
            } else {
                adminLabelRef.textContent = 'Número Completo de Referencia';
                adminInputRef.placeholder = 'Ej: 000123456789';
                adminInputRef.removeAttribute('maxlength');
            }
        }
    }

    adminSelectMetodo?.addEventListener('change', (e) => actualizarCamposMetodoAdmin(e.target.value));

    adminInputTasa?.addEventListener('input', () => {
        if (adminInputUsd.value) {
            adminInputBs.value = parseFloat((parseFloat(adminInputUsd.value) * parseFloat(adminInputTasa.value)).toFixed(6));
        }
    });

    adminInputUsd?.addEventListener('input', () => {
        const tasa = parseFloat(adminInputTasa.value) || 0;
        if (tasa > 0) adminInputBs.value = parseFloat((parseFloat(adminInputUsd.value) * tasa).toFixed(6));
    });

    adminInputBs?.addEventListener('input', () => {
        const tasa = parseFloat(adminInputTasa.value) || 0;
        if (tasa > 0) adminInputUsd.value = parseFloat((parseFloat(adminInputBs.value) / tasa).toFixed(6));
    });

    document.getElementById('cerrar-modal-pago-admin')?.addEventListener('click', () => {
        if (modalPagoAdmin) modalPagoAdmin.style.display = 'none';
    });

    document.getElementById('form-pago-admin')?.addEventListener('submit', async (e) => {
        e.preventDefault();

        const btnSubmit = e.target.querySelector('button[type="submit"]');
        const originalText = btnSubmit.innerHTML;

        const id = document.getElementById('admin-pago-cliente-id').value;
        const montoFinalUSD = parseFloat(adminInputUsd.value) || 0;
        const tasaManualSeleccionada = parseFloat(adminInputTasa.value) || 0;
        const fechaReporte = document.getElementById('admin-pago-fecha-reporte').value;
        const fechaReal = document.getElementById('admin-pago-fecha-real').value;
        const meses = parseInt(document.getElementById('admin-pago-meses').value) || 1;
        const metodo = adminSelectMetodo.value;
        const referencia = metodo === 'efectivo' ? 'N/A' : adminInputRef.value.trim();
        const numeroFactura = document.getElementById('admin-pago-factura').value.trim();
        const destinoEstado = document.getElementById('admin-pago-destino').value;

        if (tasaManualSeleccionada <= 0) {
            mostrarToast("Error", "Ingresa una tasa válida mayor a 0.");
            return;
        }

        const cliente = clientes.find(c => c.id == id);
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

                const datosPago = {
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
                    estado: destinoEstado
                };

                if (destinoEstado === 'aprobado') {
                    const batch = db.batch();
                    batch.set(colPagos.doc(String(idPagoNuevo)), datosPago);

                    const baseTime = cliente.fechaVencimiento || Date.now();
                    const nuevoVencimiento = baseTime + (meses * 28 * 24 * 60 * 60 * 1000);
                    batch.update(colAfiliados.doc(String(cliente.id)), {
                        estado: 'aldia',
                        montoPendiente: 0,
                        montoAprobadoHistorial: (cliente.montoAprobadoHistorial || 0) + montoFinalUSD,
                        fechaVencimiento: nuevoVencimiento
                    });

                    await batch.commit();
                    mostrarToast("¡Pago Aprobado!", "Registrado directamente en contabilidad.");
                } else {
                    await colPagos.doc(String(idPagoNuevo)).set(datosPago);
                    mostrarToast("¡Pago Reportado!", "Enviado a la pestaña de Pagos en Revisión.");
                }

                if (modalPagoAdmin) modalPagoAdmin.style.display = 'none';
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

    // =========================================================
    // GESTIÓN DE AFILIADOS (CREAR, EDITAR, ELIMINAR, EXCEL)
    // =========================================================
    let clienteEliminarId = null;
    const modalEliminar = document.getElementById('modal-eliminar-afiliado');
    window.confirmarEliminar = (id) => {
        clienteEliminarId = id;
        if(modalEliminar) modalEliminar.style.display = 'flex';
    };

    document.getElementById('btn-cancelar-eliminar')?.addEventListener('click', () => {
        if(modalEliminar) modalEliminar.style.display = 'none';
        clienteEliminarId = null;
    });

    document.getElementById('btn-confirmar-eliminar')?.addEventListener('click', async (e) => {
        if(clienteEliminarId) {
            const btnSubmit = e.target;
            const originalText = btnSubmit.innerHTML;
            btnSubmit.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';
            btnSubmit.disabled = true;
            
            try {
                await colAfiliados.doc(String(clienteEliminarId)).delete();
                if(modalEliminar) modalEliminar.style.display = 'none';
                mostrarToast("Afiliado Eliminado", "El registro ha sido borrado.");
            } catch(error) {
                console.error(error);
                mostrarToast("Error", "No se pudo borrar el registro.");
            } finally {
                btnSubmit.innerHTML = originalText;
                btnSubmit.disabled = false;
            }
        }
    });

    const formCliente = document.getElementById('form-cliente');
    document.getElementById('btn-agregar-cliente')?.addEventListener('click', () => {
        if(formCliente) formCliente.reset();
        document.getElementById('cli-id-editar').value = '';
        document.getElementById('cli-funerario').value = 'si';
        document.getElementById('cli-cremacion').value = 'no';
        document.getElementById('titulo-modal-cliente').innerHTML = '<i class="fa-solid fa-user-plus" style="color: #006412; margin-right: 8px;"></i>Registrar Afiliado';
        
        const inputFecha = document.getElementById('cli-vence');
        if (inputFecha) inputFecha.value = new Date(Date.now() + (28 * 24 * 60 * 60 * 1000)).toISOString().split('T')[0];
        document.getElementById('modal-cliente').style.display = 'flex';
    });

    document.getElementById('cerrar-modal-cliente')?.addEventListener('click', () => {
        document.getElementById('modal-cliente').style.display = 'none';
    });

    window.editarCliente = (id) => {
        const c = clientes.find(item => item.id == id);
        if(!c) return;

        document.getElementById('cli-id-editar').value = c.id;
        document.getElementById('cli-nombre').value = c.nombre || '';
        document.getElementById('cli-cedula').value = c.cedula || '';
        document.getElementById('cli-asociado').value = c.numeroAsociado || '';
        document.getElementById('cli-contrato').value = c.contrato || '';
        document.getElementById('cli-telefono').value = c.telefono || '';
        document.getElementById('cli-funerario').value = (c.tieneFunerario !== false) ? 'si' : 'no';
        document.getElementById('cli-cremacion').value = c.tieneCremacion ? 'si' : 'no';
        
        const f = new Date(c.fechaVencimiento);
        document.getElementById('cli-vence').value = `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}`;
        
        document.getElementById('titulo-modal-cliente').innerHTML = '<i class="fa-solid fa-user-pen" style="color: #006412; margin-right: 8px;"></i>Editar Afiliado';
        document.getElementById('modal-cliente').style.display = 'flex';
    };

    if(formCliente) {
        formCliente.addEventListener('submit', async (e) => {
            e.preventDefault();
            const btnSubmit = e.target.querySelector('button[type="submit"]');
            const originalText = btnSubmit.innerHTML;
            btnSubmit.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Guardando...';
            btnSubmit.disabled = true;

            try {
                const fechaInput = document.getElementById('cli-vence').value;
                const timestampVencimiento = fechaInput ? new Date(`${fechaInput}T23:59:59`).getTime() : Date.now() + (28 * 86400000);
                const editId = document.getElementById('cli-id-editar').value;

                if (editId) {
                    await colAfiliados.doc(String(editId)).update({
                        nombre: document.getElementById('cli-nombre').value.trim(),
                        cedula: document.getElementById('cli-cedula').value.trim(),
                        numeroAsociado: document.getElementById('cli-asociado').value.trim(),
                        contrato: document.getElementById('cli-contrato').value.trim(),
                        telefono: document.getElementById('cli-telefono').value.trim(),
                        tieneFunerario: document.getElementById('cli-funerario').value === 'si',
                        tieneCremacion: document.getElementById('cli-cremacion').value === 'si',
                        fechaVencimiento: timestampVencimiento
                    });
                } else {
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
                }

                formCliente.reset();
                document.getElementById('cli-id-editar').value = '';
                document.getElementById('modal-cliente').style.display = 'none';
                mostrarToast("Afiliado Guardado", "El directorio en la nube se ha actualizado.");
            } catch (error) {
                console.error(error);
                mostrarToast("❌ Error", "No se pudo guardar la información.");
            } finally {
                btnSubmit.innerHTML = originalText;
                btnSubmit.disabled = false;
            }
        });
    }

    document.getElementById('btn-exportar-excel')?.addEventListener('click', () => {
        if (clientes.length === 0) return mostrarToast("Atención", "No hay afiliados para exportar.");
        const datosExcel = clientes.map(c => ({
            "N° Asociado": c.numeroAsociado || 'N/A', "Registro Funerario": c.contrato || 'N/A', "Nombre": c.nombre || 'N/A',
            "Cédula": c.cedula || 'N/A', "Teléfono": c.telefono || 'N/A',
            "Aporte Funerario": (c.tieneFunerario !== false) ? 'Sí' : 'No', "Cremación": c.tieneCremacion ? 'Sí' : 'No',
            "Vencimiento (Pago hasta)": c.fechaVencimiento ? new Date(c.fechaVencimiento).toLocaleDateString('es-ES') : 'N/A'
        }));
        if (typeof XLSX !== 'undefined') {
            const hoja = XLSX.utils.json_to_sheet(datosExcel);
            const libro = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(libro, hoja, "Directorio");
            XLSX.writeFile(libro, "Reporte_Afiliados_Cooperativa.xlsx");
        } else {
            mostrarToast("Error", "No se pudo cargar la librería Excel.");
        }
    });

    // =========================================================
    // EDITAR Y ELIMINAR PAGOS DEL HISTORIAL CONTABLE
    // =========================================================
    const campoEditar = (id) => document.getElementById('edit-pago-' + id);
    const redondear = (n) => parseFloat(n.toFixed(6));

    function actualizarCamposMetodoEditar(metodo) {
        const contenedor = campoEditar('contenedor-referencia');
        const label = campoEditar('label-referencia');
        const input = campoEditar('referencia');

        if (metodo === 'efectivo') {
            contenedor.style.display = 'none';
            input.removeAttribute('required');
            return;
        }
        contenedor.style.display = 'block';
        input.setAttribute('required', 'true');
        if (metodo === 'pago_movil') {
            label.textContent = 'Últimos 4 dígitos de Referencia';
            input.setAttribute('maxlength', '4');
        } else {
            label.textContent = 'Número Completo de Referencia';
            input.removeAttribute('maxlength');
        }
    }

    const recalcularBsEditar = () => {
        const usd = parseFloat(campoEditar('usd').value);
        const tasa = parseFloat(campoEditar('tasa').value);
        if (usd >= 0 && tasa > 0) campoEditar('bs').value = redondear(usd * tasa);
    };

    window.abrirModalEditarPago = (idPago) => {
        const pago = pagosAprobados.find(p => p.idPago === idPago);
        if(!pago) return;
        const cliente = clientes.find(c => c.id == pago.clienteId || c.cedula === pago.cedula);
        const datos = cliente || pago;
        const tieneFunerario = datos.tieneFunerario !== false;
        const tieneCremacion = datos.tieneCremacion === true;
        const montoFunerario = (datos.numeroAsociado == '1974') ? 10 : 5;
        const cuotaMensual = (tieneFunerario ? montoFunerario + (tieneCremacion ? 7 : 2) : 2) + 2 + 1;

        campoEditar('id').value = pago.idPago;
        campoEditar('fecha-reporte').value = pago.fechaPagoReporte || '';
        campoEditar('fecha-real').value = pago.fechaPagoReal || pago.fechaPagoReporte || '';
        campoEditar('usd').value = redondear(pago.montoTotalUSD || 0);
        campoEditar('tasa').value = pago.tasaManual || 1;
        campoEditar('factura').value = pago.numeroFactura || '';
        campoEditar('metodo').value = pago.metodo || 'efectivo';
        campoEditar('referencia').value = (pago.referencia && pago.referencia !== 'N/A') ? pago.referencia : '';
        recalcularBsEditar();
        actualizarCamposMetodoEditar(campoEditar('metodo').value);

        const inputMeses = campoEditar('meses');
        inputMeses.value = pago.meses || 1;
        inputMeses.setAttribute('data-cuota', cuotaMensual);
        document.getElementById('modal-editar-pago').style.display = 'flex';
    };

    campoEditar('meses')?.addEventListener('input', (e) => {
        const meses = parseInt(e.target.value) || 1;
        const cuotaBase = parseFloat(e.target.getAttribute('data-cuota')) || 0;
        if (cuotaBase > 0) {
            campoEditar('usd').value = redondear(cuotaBase * meses);
            recalcularBsEditar();
        }
    });
    campoEditar('usd')?.addEventListener('input', recalcularBsEditar);
    campoEditar('tasa')?.addEventListener('input', recalcularBsEditar);
    campoEditar('bs')?.addEventListener('input', () => {
        const bs = parseFloat(campoEditar('bs').value);
        const tasa = parseFloat(campoEditar('tasa').value);
        if (bs >= 0 && tasa > 0) campoEditar('usd').value = redondear(bs / tasa);
    });
    campoEditar('metodo')?.addEventListener('change', (e) => {
        campoEditar('referencia').value = '';
        actualizarCamposMetodoEditar(e.target.value);
    });

    document.getElementById('cerrar-modal-editar-pago')?.addEventListener('click', () => {
        document.getElementById('modal-editar-pago').style.display = 'none';
    });

    document.getElementById('form-editar-pago')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btnSubmit = e.target.querySelector('button[type="submit"]');
        const originalText = btnSubmit.innerHTML;

        const idPago = parseInt(campoEditar('id').value);
        const nuevoUSD = parseFloat(campoEditar('usd').value) || 0;
        const nuevaTasa = parseFloat(campoEditar('tasa').value) || 0;
        const nuevosMeses = parseInt(campoEditar('meses').value) || 1;
        const nuevoMetodo = campoEditar('metodo').value;

        if (nuevoUSD <= 0 || nuevaTasa <= 0) {
            mostrarToast("Error", "El monto y la tasa deben ser mayores a 0.");
            return;
        }

        btnSubmit.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Guardando...';
        btnSubmit.disabled = true;

        try {
            const pago = pagosAprobados.find(p => p.idPago === idPago);
            if (pago) {
                const cliente = clientes.find(c => c.id == pago.clienteId || c.cedula === pago.cedula);
                const datos = cliente || pago;
                const tieneFunerario = datos.tieneFunerario !== false;
                const tieneCremacion = datos.tieneCremacion === true;
                const montoFunerario = (datos.numeroAsociado == '1974') ? 10 : 5;
                const funerarioUSD = tieneFunerario ? (montoFunerario * nuevosMeses) : 0;
                const adminUSD = 2 * nuevosMeses;
                const proteccionUSD = tieneFunerario ? ((tieneCremacion ? 7 : 2) * nuevosMeses) : 0;
                const ahorrosUSD = Math.max(0, nuevoUSD - funerarioUSD - adminUSD - proteccionUSD);

                const batch = db.batch();
                batch.update(colPagos.doc(String(idPago)), {
                    fechaPagoReporte: campoEditar('fecha-reporte').value,
                    fechaPagoReal: campoEditar('fecha-real').value,
                    numeroFactura: campoEditar('factura').value.trim(),
                    metodo: nuevoMetodo,
                    referencia: nuevoMetodo === 'efectivo' ? 'N/A' : campoEditar('referencia').value.trim(),
                    montoTotalUSD: nuevoUSD,
                    tasaManual: nuevaTasa,
                    meses: nuevosMeses,
                    tieneFunerario: tieneFunerario,
                    tieneCremacion: tieneCremacion,
                    funerarioUSD: funerarioUSD,
                    adminUSD: adminUSD,
                    proteccionUSD: proteccionUSD,
                    ahorrosUSD: ahorrosUSD
                });

                // Ajusta al afiliado solo por la diferencia con el pago anterior
                if (cliente) {
                    const difMeses = nuevosMeses - (parseInt(pago.meses) || 1);
                    const difUSD = nuevoUSD - (parseFloat(pago.montoTotalUSD) || 0);
                    const cambios = {
                        montoAprobadoHistorial: (cliente.montoAprobadoHistorial || 0) + difUSD
                    };
                    if (difMeses !== 0 && cliente.fechaVencimiento) {
                        cambios.fechaVencimiento = cliente.fechaVencimiento + (difMeses * 28 * 24 * 60 * 60 * 1000);
                    }
                    batch.update(colAfiliados.doc(String(cliente.id)), cambios);
                }

                await batch.commit();
                document.getElementById('modal-editar-pago').style.display = 'none';
                mostrarToast("Pago Actualizado", "La contabilidad se recalculó.");
            }
        } catch(error) {
            console.error(error);
            mostrarToast("❌ Error", "Falló al editar el pago.");
        } finally {
            btnSubmit.innerHTML = originalText;
            btnSubmit.disabled = false;
        }
    });

    window.eliminarPagoHistorial = async (idPago) => {
        if (confirm("¿Seguro de que deseas eliminar este pago? Se recalculará la contabilidad.")) {
            try {
                await colPagos.doc(String(idPago)).delete();
                mostrarToast("Pago Eliminado", "Borrado exitosamente de la nube.");
            } catch(error) {
                console.error(error);
                mostrarToast("❌ Error", "No se pudo borrar el pago.");
            }
        }
    };

    verificarYMigrarDatosAntiguos().then(() => {
        escucharFinanzasEnTiempoReal();
        escucharNubeEnTiempoReal();
    });
});